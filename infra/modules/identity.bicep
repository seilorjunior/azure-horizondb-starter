targetScope = 'resourceGroup'

extension 'br:mcr.microsoft.com/bicep/extensions/microsoftgraph/v1.0:1.0.0'

param displayName string
param uniqueName string

var scopeId = guid(uniqueName, 'access_as_user')

// Keep identifierUris/redirects out of this bootstrap PATCH so reprovisioning
// does not clear the configuration applied after the generated appId is known.
resource application 'Microsoft.Graph/applications@v1.0' = {
  displayName: displayName
  uniqueName: uniqueName
  signInAudience: 'AzureADMyOrg'
  api: {
    requestedAccessTokenVersion: 2
    oauth2PermissionScopes: [
      {
        id: scopeId
        value: 'access_as_user'
        type: 'User'
        isEnabled: true
        adminConsentDisplayName: 'Use Field Notes'
        adminConsentDescription: 'Create and manage your own Field Notes observations.'
        userConsentDisplayName: 'Use your Field Notes notebook'
        userConsentDescription: 'Create and manage your own observations as your signed-in identity.'
      }
    ]
  }
}

resource servicePrincipal 'Microsoft.Graph/servicePrincipals@v1.0' = {
  appId: application.appId
}

output clientId string = application.appId
output applicationObjectId string = application.id
output servicePrincipalObjectId string = servicePrincipal.id
output delegatedScopeId string = scopeId
