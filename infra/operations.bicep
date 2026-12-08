targetScope = 'resourceGroup'

@description('Opt-in template: review alert costs and budget scope before deploying separately.')
param location string
@minLength(3)
@maxLength(16)
param prefix string
param workspaceResourceId string
param appName string
@description('Approved notification recipient; do not commit real contact details to parameter files.')
param notificationEmail string
@minValue(1)
@description('Approved monthly amount in the subscription billing currency. A budget does not cap spending.')
param monthlyBudget int
@description('First day of the approved budget month, for example YYYY-MM-01T00:00:00Z.')
param budgetStartDate string
@description('Approved budget expiry date in ISO 8601 UTC.')
param budgetEndDate string

resource actionGroup 'Microsoft.Insights/actionGroups@2023-01-01' = {
  name: '${prefix}-operations'
  location: 'global'
  properties: {
    groupShortName: '${take(prefix, 8)}-ops'
    enabled: true
    emailReceivers: [
      { name: 'operator', emailAddress: notificationEmail, useCommonAlertSchema: true }
    ]
  }
}

var rules = [
  {
    name: 'api-errors'
    description: 'Five or more HTTP 5xx responses in five minutes.'
    filter: 'tostring(event.event) == "http_request" and toint(event.status) >= 500'
    threshold: 5
  }
  {
    name: 'database-readiness'
    description: 'Three or more database readiness failures in five minutes.'
    filter: 'tostring(event.event) == "database_readiness_failed"'
    threshold: 3
  }
]

resource alerts 'Microsoft.Insights/scheduledQueryRules@2023-12-01' = [for rule in rules: {
  name: '${prefix}-${rule.name}'
  location: location
  kind: 'LogAlert'
  properties: {
    displayName: '${prefix} ${rule.name}'
    description: rule.description
    enabled: true
    severity: 2
    evaluationFrequency: 'PT5M'
    windowSize: 'PT5M'
    autoMitigate: true
    skipQueryValidation: false
    scopes: [workspaceResourceId]
    actions: { actionGroups: [actionGroup.id] }
    criteria: {
      allOf: [
        {
          query: format('''
            ContainerAppConsoleLogs_CL
            | where ContainerAppName_s == '{0}'
            | extend event = parse_json(Log_s)
            | where {1}
            ''', appName, rule.filter)
          timeAggregation: 'Count'
          operator: 'GreaterThanOrEqual'
          threshold: rule.threshold
          failingPeriods: { numberOfEvaluationPeriods: 1, minFailingPeriodsToAlert: 1 }
        }
      ]
    }
  }
}]

resource budget 'Microsoft.Consumption/budgets@2024-08-01' = {
  name: '${prefix}-monthly'
  properties: {
    category: 'Cost'
    amount: monthlyBudget
    timeGrain: 'Monthly'
    timePeriod: { startDate: budgetStartDate, endDate: budgetEndDate }
    notifications: {
      actual80: {
        enabled: true
        operator: 'GreaterThanOrEqualTo'
        threshold: 80
        thresholdType: 'Actual'
        contactEmails: [notificationEmail]
      }
      forecast100: {
        enabled: true
        operator: 'GreaterThanOrEqualTo'
        threshold: 100
        thresholdType: 'Forecasted'
        contactEmails: [notificationEmail]
      }
    }
  }
}
