targetScope = 'resourceGroup'

extension 'br:mcr.microsoft.com/bicep/extensions/microsoftgraph/v1.0:1.0.0'

param displayName string
param uniqueName string
param clientId string
param delegatedScopeId string
param appOrigin string

// A second upsert avoids referencing the app's generated ID in its own body.
resource application 'Microsoft.Graph/applications@v1.0' = {
  displayName: displayName
  uniqueName: uniqueName
  identifierUris: ['api://${clientId}']
  spa: {
    redirectUris: [
      'http://localhost:5173'
      'http://localhost:8080'
      appOrigin
    ]
  }
  web: {
    implicitGrantSettings: {
      enableAccessTokenIssuance: false
      enableIdTokenIssuance: false
    }
  }
  requiredResourceAccess: [
    {
      resourceAppId: clientId
      resourceAccess: [
        { id: delegatedScopeId, type: 'Scope' }
      ]
    }
  ]
}

output clientId string = application.appId
