param location string
param processorObjectId string
@secure()
param receiverCredentials object

var suffix = uniqueString(resourceGroup().id)
var name = 'pokescout-ebay-${suffix}'

resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: 'psdelete${suffix}'
  location: location
  kind: 'StorageV2'
  sku: { name: 'Standard_LRS' }
  properties: {
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false
    accessTier: 'Hot'
  }
}
resource blobs 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: storage
  name: 'default'
}
resource packages 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobs
  name: 'deployments'
  properties: { publicAccess: 'None' }
}
resource queues 'Microsoft.Storage/storageAccounts/queueServices@2023-05-01' = {
  parent: storage
  name: 'default'
}
resource queue 'Microsoft.Storage/storageAccounts/queueServices/queues@2023-05-01' = {
  parent: queues
  name: 'ebay-deletions'
}
resource identity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'id-ebay-deletions'
  location: location
}
// Host locks, secrets and the deployment package use the dedicated account's blob service.
resource hostStorage 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(storage.id, identity.id, 'host-blob-owner')
  scope: storage
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'b7e6dc6d-f1e8-4753-8033-0f276bb0955b')
    principalType: 'ServicePrincipal'
    principalId: identity.properties.principalId
  }
}
resource sender 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(queue.id, identity.id, 'message-sender')
  scope: queue
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'c6a89b2d-59bc-44d0-9896-0f6e12d7b80a')
    principalType: 'ServicePrincipal'
    principalId: identity.properties.principalId
  }
}
resource processor 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(queue.id, processorObjectId, 'message-processor')
  scope: queue
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '8a0f0c08-91a1-4084-bc3d-661d67233fed')
    principalType: 'User'
    principalId: processorObjectId
  }
}
resource plan 'Microsoft.Web/serverfarms@2024-11-01' = {
  name: 'plan-ebay-deletions'
  location: location
  kind: 'functionapp'
  sku: { name: 'FC1', tier: 'FlexConsumption' }
  properties: { reserved: true }
}
resource app 'Microsoft.Web/sites@2024-11-01' = {
  name: name
  location: location
  kind: 'functionapp,linux'
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${identity.id}': {} }
  }
  properties: {
    serverFarmId: plan.id
    httpsOnly: true
    siteConfig: {
      ftpsState: 'Disabled'
      minTlsVersion: '1.2'
    }
    functionAppConfig: {
      deployment: {
        storage: {
          type: 'blobContainer'
          value: '${storage.properties.primaryEndpoints.blob}${packages.name}'
          authentication: {
            type: 'UserAssignedIdentity'
            userAssignedIdentityResourceId: identity.id
          }
        }
      }
      scaleAndConcurrency: {
        instanceMemoryMB: 512
        maximumInstanceCount: 40
        triggers: { http: { perInstanceConcurrency: 8 } }
      }
      runtime: { name: 'node', version: '24' }
    }
  }
  dependsOn: [hostStorage, sender, packages]
}
var url = 'https://${app.properties.defaultHostName}/ebay/account-deletion'
var queueAddress = '${storage.properties.primaryEndpoints.queue}${queue.name}'
resource settings 'Microsoft.Web/sites/config@2024-11-01' = {
  parent: app
  name: 'appsettings'
  properties: {
    AzureWebJobsStorage__accountName: storage.name
    AzureWebJobsStorage__credential: 'managedidentity'
    AzureWebJobsStorage__clientId: identity.properties.clientId
    AZURE_CLIENT_ID: identity.properties.clientId
    EBAY_DELETION_QUEUE_URL: queueAddress
    EBAY_DELETION_ENDPOINT: url
    EBAY_DELETION_VERIFICATION_TOKEN: receiverCredentials.verificationToken
    EBAY_CLIENT_ID: receiverCredentials.clientId
    EBAY_CLIENT_SECRET: receiverCredentials.clientSecret
  }
}
output endpoint string = url
output queueUrl string = queueAddress
output appName string = app.name
