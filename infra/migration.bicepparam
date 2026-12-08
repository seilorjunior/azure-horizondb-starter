using './modules/migration.bicep'

param location = readEnvironmentVariable('AZURE_LOCATION')
param prefix = readEnvironmentVariable('LAB_PREFIX')
param environmentResourceId = readEnvironmentVariable('LAB_ENVIRONMENT_ID')
param pullIdentityId = readEnvironmentVariable('LAB_PULL_IDENTITY_ID')
param registryLoginServer = readEnvironmentVariable('AZURE_CONTAINER_REGISTRY_ENDPOINT')
param image = readEnvironmentVariable('SERVICE_APP_IMAGE_NAME')
param databaseHost = readEnvironmentVariable('LAB_DB_HOST')
param administratorPassword = readEnvironmentVariable('LAB_ADMIN_PASSWORD', '')
param migrationMode = readEnvironmentVariable('LAB_MIGRATION_MODE')
param appDatabasePassword = readEnvironmentVariable('LAB_APP_DB_PASSWORD')
