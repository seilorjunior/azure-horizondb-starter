targetScope = 'subscription'

param environmentName string
param location string
@minLength(3)
@maxLength(16)
param prefix string
@description('Regional AMD generation returned by the HorizonDB capabilities API.')
param computeGeneration string
@secure()
@minLength(16)
@maxLength(128)
param administratorPassword string

var suffix = uniqueString(subscription().id, environmentName, location)
var tags = { 'azd-env-name': environmentName }
var identityUniqueName = 'fieldnotes-${uniqueString(tenant().tenantId, subscription().id, environmentName, location)}'
var identityDisplayName = '${prefix} Field Notes (${environmentName})'

resource group 'Microsoft.Resources/resourceGroups@2024-03-01' = {
  name: 'rg-${environmentName}'
  location: location
  tags: tags
}

module identity './modules/identity.bicep' = {
  name: 'identity'
  scope: group
  params: {
    displayName: identityDisplayName
    uniqueName: identityUniqueName
  }
}

module bootstrap './modules/bootstrap.bicep' = {
  name: 'bootstrap'
  scope: group
  params: {
    location: location
    prefix: prefix
    registryName: 'cr${suffix}'
    tags: tags
  }
  dependsOn: [identity]
}

module platform './modules/platform.bicep' = {
  name: 'platform'
  scope: group
  params: {
    location: location
    prefix: prefix
    clusterName: '${prefix}-${suffix}'
    computeGeneration: int(computeGeneration)
    administratorPassword: administratorPassword
    tags: tags
  }
  dependsOn: [identity]
}

module identityConfiguration './modules/identity-configuration.bicep' = {
  name: 'identity-configuration'
  scope: group
  params: {
    displayName: identityDisplayName
    uniqueName: identityUniqueName
    clientId: identity.outputs.clientId
    delegatedScopeId: identity.outputs.delegatedScopeId
    appOrigin: platform.outputs.appOrigin
  }
}

output AZURE_RESOURCE_GROUP string = group.name
output AZURE_CONTAINER_REGISTRY_ENDPOINT string = bootstrap.outputs.registryLoginServer
output LAB_PULL_IDENTITY_ID string = bootstrap.outputs.pullIdentityId
output LAB_ENVIRONMENT_ID string = platform.outputs.environmentResourceId
output LAB_CLUSTER_ID string = platform.outputs.clusterResourceId
output LAB_TENANT_ID string = tenant().tenantId
output LAB_CLIENT_ID string = identityConfiguration.outputs.clientId
output LAB_ENTRA_APPLICATION_OBJECT_ID string = identity.outputs.applicationObjectId
output LAB_ENTRA_SERVICE_PRINCIPAL_ID string = identity.outputs.servicePrincipalObjectId
output LAB_ENTRA_APPLICATION_UNIQUE_NAME string = identityUniqueName
output LAB_APP_ORIGIN string = platform.outputs.appOrigin
