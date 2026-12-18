import { defineAuth } from '@aws-amplify/backend';
import { postConfirmation } from '../functions/post-confirmation-lambda/resource';
import { preTokenGeneration } from '../functions/pre-token-generation/resource';

export const auth = defineAuth({
  loginWith: {
    email: true,
  },
  groups: ['Admin', 'Dispatcher', 'Technician'],
  userAttributes: {
    'custom:role': {
      dataType: 'String',
      mutable: true,
    },
  },
  triggers: {
    postConfirmation,
    preTokenGeneration,
  },
  access: (allow) => [
    allow.resource(postConfirmation).to(['addUserToGroup']),
  ],
});
