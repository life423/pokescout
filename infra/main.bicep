targetScope = 'subscription'

param location string = 'eastus2'
param processorObjectId string
@secure()
param receiverCredentials object

resource group 'Microsoft.Resources/resourceGroups@2024-03-01' = {
  name: 'rg-pokescout-ebay'
  location: location
  tags: { application: 'pokescout', component: 'ebay-deletions' }
}

module receiver './receiver.bicep' = {
  name: 'pokescout-receiver'
  scope: group
  params: {
    location: location
    processorObjectId: processorObjectId
    receiverCredentials: receiverCredentials
  }
}
output endpoint string = receiver.outputs.endpoint
output appName string = receiver.outputs.appName
output queueUrl string = receiver.outputs.queueUrl
