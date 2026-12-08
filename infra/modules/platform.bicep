targetScope = 'resourceGroup'

param tags object = {}

@description('Azure region. Validate HorizonDB capacity before deployment.')
param location string

@description('Short lowercase lab prefix.')
@minLength(3)
@maxLength(16)
param prefix string = 'fieldnotes'

@description('Globally unique HorizonDB cluster name.')
param clusterName string

@description('Regional AMD generation returned by the HorizonDB capabilities API. No guessed default.')
@minValue(1)
param computeGeneration int

@description('HorizonDB bootstrap administrator password. The API never receives it.')
@secure()
@minLength(16)
@maxLength(128)
param administratorPassword string

module network 'br/public:avm/res/network/virtual-network:0.10.2' = {
  name: 'network'
  params: {
    name: '${prefix}-vnet'
    tags: tags
    location: location
    enableTelemetry: false
    addressPrefixes: ['10.52.0.0/16']
    subnets: [
      {
        name: 'apps'
        addressPrefix: '10.52.0.0/23'
        delegation: 'Microsoft.App/environments'
      }
      {
        name: 'endpoints'
        addressPrefix: '10.52.2.0/24'
        privateEndpointNetworkPolicies: 'Disabled'
      }
    ]
  }
}

module logs 'br/public:avm/res/operational-insights/workspace:0.16.2' = {
  name: 'logs'
  params: {
    name: '${prefix}-logs'
    tags: tags
    location: location
    skuName: 'PerGB2018'
    dailyQuotaGb: '1'
    enableTelemetry: false
  }
}

module environment 'br/public:avm/res/app/managed-environment:0.17.1' = {
  name: 'environment'
  params: {
    name: '${prefix}-env'
    tags: tags
    location: location
    enableTelemetry: false
    infrastructureSubnetResourceId: network.outputs.subnetResourceIds[0]
    internal: false
    publicNetworkAccess: 'Enabled'
    zoneRedundant: false
    workloadProfiles: [
      { name: 'Consumption', workloadProfileType: 'Consumption' }
    ]
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsWorkspaceResourceId: logs.outputs.resourceId
    }
  }
}

// HorizonDB has no AVM. Use the documented HorizonDB ARM contract, not Flexible Server.
resource cluster 'Microsoft.HorizonDb/clusters@2026-10-01-preview' = {
  name: clusterName
  location: location
  tags: tags
  properties: {
    postgreSqlVersion: '17'
    network: { publicAccess: 'Disabled' }
    backup: { geoRedundancy: 'Disabled', retentionDays: 7 }
  }
}

resource pool 'Microsoft.HorizonDb/clusters/pools@2026-10-01-preview' = {
  parent: cluster
  name: 'defaultpool'
  properties: {
    computeModel: {
      type: 'Provisioned'
      computeProcessor: 'AMD'
      computeGeneration: computeGeneration
      vCores: 2
    }
    nodeCount: 1
    highAvailability: { mode: 'Disabled' }
  }
}

resource passwordAuth 'Microsoft.HorizonDb/clusters/authentications@2026-10-01-preview' = {
  parent: cluster
  name: 'passwordMethod'
  properties: {
    state: 'Enabled'
    administratorLogin: 'horizonadmin'
    administratorLoginPassword: administratorPassword
  }
  dependsOn: [pool]
}

module dns 'br/public:avm/res/network/private-dns-zone:0.8.1' = {
  name: 'dns'
  params: {
    name: 'privatelink.horizondb.azure.com'
    enableTelemetry: false
    virtualNetworkLinks: [
      {
        virtualNetworkResourceId: network.outputs.resourceId
        registrationEnabled: false
      }
    ]
  }
}

module endpoint 'br/public:avm/res/network/private-endpoint:0.12.2' = {
  name: 'endpoint'
  params: {
    name: '${prefix}-db-pe'
    tags: tags
    location: location
    enableTelemetry: false
    subnetResourceId: network.outputs.subnetResourceIds[1]
    privateLinkServiceConnections: [
      {
        name: '${prefix}-readwrite'
        properties: {
          privateLinkServiceId: cluster.id
          groupIds: [clusterName]
        }
      }
    ]
    privateDnsZoneGroup: {
      name: 'horizondb'
      privateDnsZoneGroupConfigs: [
        { name: 'horizondb', privateDnsZoneResourceId: dns.outputs.resourceId }
      ]
    }
  }
  dependsOn: [passwordAuth]
}

output clusterResourceId string = cluster.id
output environmentResourceId string = environment.outputs.resourceId
output privateEndpointId string = endpoint.outputs.resourceId

output appOrigin string = 'https://${prefix}-app.${environment.outputs.defaultDomain}'
