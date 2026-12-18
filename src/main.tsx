// 1. Ensure Amplify is configured first before any service or component is imported/evaluated
import {
  ensureAmplifyConfigured,
  getAmplifyConfigStatus,
} from './amplify-config';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import {
  signUp,
  type SignUpInput,
} from 'aws-amplify/auth';
import { Authenticator } from '@aws-amplify/ui-react';
import '@aws-amplify/ui-react/styles.css';

import './index.css';
import App from './App';
import Providers from './app/providers';
import AmplifyConfigFallback from './components/common/AmplifyConfigFallback';
import { AuthRoleProvider } from './contexts/AuthRoleProvider';

const formFields = {
  signUp: {
    email: {
      order: 1,
      isRequired: true,
    },
    password: {
      order: 2,
      isRequired: true,
    },
    confirm_password: {
      order: 3,
      isRequired: true,
    },
  },
};

const normalizeSignUpInput = (input: SignUpInput): SignUpInput => {
  return {
    ...input,
    options: {
      ...input.options,
      userAttributes: {
        ...input.options?.userAttributes,
        // Self-signups start without Admin org access until completing OrganizationOnboarding
        'custom:role': 'Technician',
      },
    },
  };
};

const services = {
  async handleSignUp(input: SignUpInput) {
    return signUp(normalizeSignUpInput(input));
  },
};

let isAmplifyReady: boolean;
let amplifyInitErrors: string[] = [];

try {
  const configured = ensureAmplifyConfigured();
  const status = getAmplifyConfigStatus();
  isAmplifyReady = configured && status.configured;
  if (!isAmplifyReady) {
    amplifyInitErrors = status.configureError
      ? Array.from(new Set([...status.errors, status.configureError]))
      : status.errors;
  }
} catch (err) {
  const message =
    err instanceof Error ? err.message : 'Unexpected Amplify configuration error.';
  console.error('[Amplify] Configuration failed during app bootstrap:', err);
  isAmplifyReady = false;
  amplifyInitErrors = [message];
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isAmplifyReady ? (
      <Authenticator
        formFields={formFields}
        services={services}
      >
        <Providers>
          <AuthRoleProvider>
            <App />
          </AuthRoleProvider>
        </Providers>
      </Authenticator>
    ) : (
      <Providers>
        <AmplifyConfigFallback
          configError={amplifyInitErrors[0] ?? null}
          validationErrors={amplifyInitErrors}
        />
      </Providers>
    )}
  </StrictMode>,
);