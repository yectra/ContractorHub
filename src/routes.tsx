import { createBrowserRouter } from 'react-router-dom';
import RoleBasedRouter from './components/auth/RoleBasedRouter';
import RoleGuard from './components/auth/RoleGuard';
import ProtectedRoute from './components/auth/ProtectedRoute';
import Dashboard from './app/Dashboard';
import NotFoundPage from './app/NotFoundPage';
import RouteErrorBoundary from './components/common/RouteErrorBoundary';
import FieldExecution from './components/admin/FieldExecution';
import TechDashboard from './components/TechDashboard';
import ClientCRMRecord from './components/admin/ClientCRMRecord';
import UserManagement from './components/admin/UserManagement';
import TechnicianManagement from './components/TechnicianManagement';
import AppLayout from './components/layout/AppLayout';
import PaymentSuccessPage from './app/PaymentSuccessPage';
import PaymentCancelPage from './app/PaymentCancelPage';

export const router = createBrowserRouter([
  {
    path: '/',
    element: (
      <ProtectedRoute>
        <RoleBasedRouter />
      </ProtectedRoute>
    ),
    errorElement: <RouteErrorBoundary />,
  },
  {
    path: '/login',
    element: <RoleBasedRouter />,
    errorElement: <RouteErrorBoundary />,
  },
  {
    path: '/payment/success',
    element: <PaymentSuccessPage />,
    errorElement: <RouteErrorBoundary />,
  },
  {
    path: '/payment/cancel',
    element: <PaymentCancelPage />,
    errorElement: <RouteErrorBoundary />,
  },
  {
    element: (
      <ProtectedRoute>
        <AppLayout />
      </ProtectedRoute>
    ),
    errorElement: <RouteErrorBoundary />,
    children: [
      {
        path: '/admin',
        element: (
          <RoleGuard allowedRoles={['Admin']}>
            <Dashboard />
          </RoleGuard>
        ),
      },
      {
        path: '/admin/dashboard',
        element: (
          <RoleGuard allowedRoles={['Admin']}>
            <Dashboard />
          </RoleGuard>
        ),
      },
      {
        path: '/crm',
        element: (
          <RoleGuard allowedRoles={['Admin']}>
            <ClientCRMRecord />
          </RoleGuard>
        ),
      },
      {
        path: '/admin/users',
        element: (
          <RoleGuard allowedRoles={['Admin']}>
            <UserManagement />
          </RoleGuard>
        ),
      },
      {
        path: '/admin/technicians',
        element: (
          <RoleGuard allowedRoles={['Admin']}>
            <TechnicianManagement />
          </RoleGuard>
        ),
      },
      {
        path: '/tech-dashboard',
        element: (
          <RoleGuard allowedRoles={['Technician', 'Admin']}>
            <TechDashboard />
          </RoleGuard>
        ),
      },
    ],
  },
  {
    path: '/technician',
    element: (
      <ProtectedRoute>
        <AppLayout activePage="tech-dashboard" hideSubHeader />
      </ProtectedRoute>
    ),
    errorElement: <RouteErrorBoundary />,
    children: [
      {
        index: true,
        element: (
          <RoleGuard allowedRoles={['Technician', 'Admin']}>
            <FieldExecution />
          </RoleGuard>
        ),
      },
    ],
  },
  {
    path: '*',
    element: <NotFoundPage />,
    errorElement: <RouteErrorBoundary />,
  },
]);
