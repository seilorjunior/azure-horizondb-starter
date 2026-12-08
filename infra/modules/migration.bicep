targetScope = 'resourceGroup'

param location string
param prefix string
param environmentResourceId string
param pullIdentityId string
param registryLoginServer string
param image string
param databaseHost string
@secure()
@maxLength(128)
param administratorPassword string = ''
@allowed(['apply', 'check'])
param migrationMode string = 'check'
@secure()
@minLength(16)
@maxLength(128)
param appDatabasePassword string

module migration 'br/public:avm/res/app/job:0.7.2' = {
  name: 'migration-job'
  params: {
    name: '${prefix}-migrate'
    location: location
    environmentResourceId: environmentResourceId
    enableTelemetry: false
    managedIdentities: { userAssignedResourceIds: [pullIdentityId] }
    registries: [{ server: registryLoginServer, identity: pullIdentityId }]
    triggerType: 'Manual'
    manualTriggerConfig: { parallelism: 1, replicaCompletionCount: 1 }
    replicaTimeout: 300
    replicaRetryLimit: 0
    secrets: concat([
      { name: 'app-db-password', value: appDatabasePassword }
    ], migrationMode == 'apply' ? [{ name: 'admin-db-password', value: administratorPassword }] : [])
    containers: [
      {
        name: 'migrate'
        image: image
        command: ['node', 'dist/api/migrate.js']
        resources: { cpu: '0.5', memory: '1Gi' }
        env: [
          { name: 'PGHOST', value: databaseHost }
          { name: 'PGPORT', value: '5432' }
          { name: 'PGDATABASE', value: 'postgres' }
          { name: 'MIGRATION_MODE', value: migrationMode }
          { name: 'PGUSER', value: migrationMode == 'apply' ? 'horizonadmin' : 'fieldnotes_app' }
          { name: 'PGPASSWORD', secretRef: migrationMode == 'apply' ? 'admin-db-password' : 'app-db-password' }
          { name: 'APP_DB_PASSWORD', secretRef: 'app-db-password' }
        ]
      }
    ]
  }
}
