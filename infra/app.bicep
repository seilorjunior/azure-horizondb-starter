targetScope = 'resourceGroup'

param location string
@minLength(3)
@maxLength(16)
param prefix string = 'fieldnotes'
param environmentResourceId string
param pullIdentityId string
param registryLoginServer string
@description('An immutable image digest or unique build tag already pushed to ACR.')
param image string
@description('Actual read-write FQDN from HorizonDB endpoint discovery, not a fabricated hostname.')
param databaseHost string
param tenantId string
param clientId string
param environmentName string
@secure()
@minLength(16)
@maxLength(128)
param appDatabasePassword string

var databaseEnv = [
  { name: 'PGHOST', value: databaseHost }
  { name: 'PGPORT', value: '5432' }
  { name: 'PGDATABASE', value: 'postgres' }
]
var registries = [
  { server: registryLoginServer, identity: pullIdentityId }
]
var identities = { userAssignedResourceIds: [pullIdentityId] }

module app 'br/public:avm/res/app/container-app:0.23.1' = {
  name: 'application'
  params: {
    name: '${prefix}-app'
    tags: {
      'azd-env-name': environmentName
      'azd-service-name': 'app'
    }
    location: location
    enableTelemetry: false
    environmentResourceId: environmentResourceId
    managedIdentities: identities
    registries: registries
    ingressExternal: true
    ingressAllowInsecure: false
    ingressTargetPort: 8080
    workloadProfileName: 'Consumption'
    secrets: [{ name: 'app-db-password', value: appDatabasePassword }]
    scaleSettings: {
      minReplicas: 0
      maxReplicas: 2
      rules: [
        { name: 'http', http: { metadata: { concurrentRequests: '20' } } }
      ]
    }
    containers: [
      {
        name: 'api'
        image: image
        resources: { cpu: '0.5', memory: '1Gi' }
        env: concat(databaseEnv, [
          { name: 'PGUSER', value: 'fieldnotes_app' }
          { name: 'PGPASSWORD', secretRef: 'app-db-password' }
          { name: 'ENTRA_TENANT_ID', value: tenantId }
          { name: 'ENTRA_CLIENT_ID', value: clientId }
          { name: 'PORT', value: '8080' }
        ])
        probes: [
          {
            type: 'Liveness'
            httpGet: { path: '/health/live', port: 8080 }
            initialDelaySeconds: 10
            periodSeconds: 30
          }
          {
            type: 'Readiness'
            httpGet: { path: '/health/ready', port: 8080 }
            initialDelaySeconds: 5
            timeoutSeconds: 20
            periodSeconds: 30
          }
        ]
      }
    ]
  }
}

output APP_URL string = 'https://${app.outputs.fqdn}'
