targetScope = 'resourceGroup'

param tags object = {}

@description('Globally unique registry name, lowercase letters and digits only.')
@minLength(5)
@maxLength(50)
param registryName string

@description('Azure deployment region, confirmed before provisioning.')
param location string

@description('Short lowercase lab prefix.')
@minLength(3)
@maxLength(16)
param prefix string = 'fieldnotes'

module pullIdentity 'br/public:avm/res/managed-identity/user-assigned-identity:0.6.0' = {
  name: 'pull-identity'
  params: {
    name: '${prefix}-pull'
    tags: tags
    location: location
    enableTelemetry: false
  }
}

module registry 'br/public:avm/res/container-registry/registry:0.13.3' = {
  name: 'registry'
  params: {
    name: registryName
    tags: tags
    location: location
    acrSku: 'Basic'
    publicNetworkAccess: 'Enabled'
    // AVM's Deny default emits network ACLs, which require Premium.
    networkRuleSetDefaultAction: 'Allow'
    anonymousPullEnabled: false
    acrAdminUserEnabled: false
    // Native azd 1.35 exchanges ARM-audience Entra tokens; RBAC still applies.
    azureADAuthenticationAsArmPolicyStatus: 'enabled'
    roleAssignmentMode: 'LegacyRegistryPermissions'
    enableTelemetry: false
    roleAssignments: [
      {
        principalId: pullIdentity.outputs.principalId
        principalType: 'ServicePrincipal'
        roleDefinitionIdOrName: '7f951dda-4ed3-4680-a7ca-43fe172d538d'
      }
    ]
  }
}

output registryLoginServer string = registry.outputs.loginServer
output pullIdentityId string = pullIdentity.outputs.resourceId
