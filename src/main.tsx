// 1. Ensure Amplify is configured first before any service or component is imported/evaluated
import {
  ensureAmplifyConfigured,
  getAmplifyConfigStatus,
} from './amplify-config';

import { StrictMode, useState } from 'react';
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
import styles from './styles/UI/RoleUI.module.scss';

type UserRole = 'Admin' | 'Technician';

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

const normalizeSignUpInput = (
  input: SignUpInput,
  role: UserRole,
): SignUpInput => {
  return {
    ...input,
    options: {
      ...input.options,
      userAttributes: {
        ...input.options?.userAttributes,
        'custom:role': role,
      },
    },
  };
};

const SignUpFormFields = () => {
  const [role, setRole] = useState<UserRole>('Technician');

  return (
    <>
      <Authenticator.SignUp.FormFields />

      <div className={styles.authRoleWrapper}>
        <label htmlFor="custom-role-select" className={styles.authRoleLabel}>
          Role *
        </label>

        <select
          id="custom-role-select"
          name="custom:role"
          value={role}
          onChange={(event) => {
            setRole(event.target.value as UserRole);
          }}
          required
          className={styles.authRoleSelect}
        >
          <option value="Technician">Technician</option>
          <option value="Admin">Admin</option>
        </select>
      </div>
    </>
  );
};

const authComponents = {
  SignUp: {
    FormFields: SignUpFormFields,
  },
};

const services = {
  async handleSignUp(input: SignUpInput) {
    const role =
      input.options?.userAttributes?.['custom:role'] as
        | UserRole
        | undefined;

    return signUp(normalizeSignUpInput(input, role ?? 'Technician'));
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
        components={authComponents}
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