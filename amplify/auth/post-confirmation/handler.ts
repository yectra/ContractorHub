import type { PostConfirmationTriggerHandler } from 'aws-lambda';
import {
  AdminAddUserToGroupCommand,
  CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';

const cognitoClient = new CognitoIdentityProviderClient({});

type UserRole = 'Admin' | 'Dispatcher' | 'Technician';

const ROLE_CANONICAL_MAP: Record<string, UserRole> = {
  admin: 'Admin',
  dispatcher: 'Dispatcher',
  dispatch: 'Dispatcher',
  technician: 'Technician',
  tech: 'Technician',
};

const normalizeUserRole = (value: string | undefined): UserRole | null => {
  if (!value) return null;
  return ROLE_CANONICAL_MAP[value.trim().toLowerCase()] ?? null;
};

export const handler: PostConfirmationTriggerHandler = async (event) => {
  const rawRole = event.request.userAttributes['custom:role'];
  const customRole = normalizeUserRole(rawRole);

  if (!customRole) {
    console.warn(
      `User ${event.userName} does not have a valid custom:role. ` +
        `Received: ${rawRole ?? 'undefined'}`,
    );

    return event;
  }

  await cognitoClient.send(
    new AdminAddUserToGroupCommand({
      UserPoolId: event.userPoolId,
      Username: event.userName,
      GroupName: customRole,
    }),
  );

  console.log(
    `Successfully added user ${event.userName} to group ${customRole}`,
  );

  return event;
};