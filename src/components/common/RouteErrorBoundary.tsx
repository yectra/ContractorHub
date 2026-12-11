import React, { useEffect } from 'react';
import { useRouteError, isRouteErrorResponse, useNavigate } from 'react-router-dom';
import { Box, Typography, Button } from '@mui/material';
import PriorityHighIcon from '@mui/icons-material/PriorityHigh';
import RefreshIcon from '@mui/icons-material/Refresh';
import SpeedIcon from '@mui/icons-material/Speed';
import NotFoundPage from '../../app/NotFoundPage';

export const RouteErrorBoundary: React.FC = () => {
  const error = useRouteError();
  const navigate = useNavigate();
  const isNotFound = isRouteErrorResponse(error) && error.status === 404;
  const routeStatus = isRouteErrorResponse(error) ? error.status : undefined;

  useEffect(() => {
    if (isNotFound) return;

    // Keep diagnostics useful without logging raw messages, response data, or tokens.
    console.error('[RouteErrorBoundary] Route failed.', {
      type: routeStatus === undefined ? 'runtime' : 'route-response',
      status: routeStatus,
      errorName: error instanceof Error ? error.name : undefined,
    });
  }, [error, isNotFound, routeStatus]);

  // Only route responses with status 404 should render the not-found experience.
  if (isNotFound) return <NotFoundPage />;

  const errorMessage =
    routeStatus === 401 || routeStatus === 403
      ? 'Your session may have expired or you may not have access to this page. Try again or return home.'
      : routeStatus !== undefined
        ? 'This page could not be loaded. Try again or return home.'
        : 'An unexpected error interrupted this page. Try again or return home.';

  return (
    <Box
      sx={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: '100vh',
        bgcolor: '#0f172a',
        color: '#f8fafc',
        p: 3,
        textAlign: 'center',
      }}
    >
      <Box
        sx={{
          bgcolor: '#1e293b',
          border: '1px solid #334155',
          borderRadius: 2,
          p: 4,
          maxWidth: 480,
          width: '100%',
          boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.5)',
        }}
      >
        <Box
          sx={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 56,
            height: 56,
            borderRadius: '50%',
            bgcolor: 'rgba(239, 68, 68, 0.15)',
            color: '#f87171',
            mb: 2,
          }}
        >
          <PriorityHighIcon sx={{ fontSize: 32 }} />
        </Box>
        <Typography variant="h5" sx={{ fontWeight: 700, mb: 1, color: '#f1f5f9' }}>
          Unable to Load View
        </Typography>
        <Typography variant="body2" sx={{ color: '#94a3b8', mb: 3 }}>
          {errorMessage}
        </Typography>
        <Box sx={{ display: 'flex', gap: 1.5, justifyContent: 'center', flexWrap: 'wrap' }}>
          <Button
            variant="contained"
            color="primary"
            startIcon={<SpeedIcon />}
            onClick={() => navigate('/')}
            sx={{ textTransform: 'none', fontWeight: 600 }}
          >
            Go to Home
          </Button>
          <Button
            variant="outlined"
            startIcon={<RefreshIcon />}
            onClick={() => window.location.reload()}
            sx={{
              textTransform: 'none',
              fontWeight: 600,
              color: '#cbd5e1',
              borderColor: '#475569',
              '&:hover': { borderColor: '#94a3b8', bgcolor: 'rgba(255,255,255,0.05)' },
            }}
          >
            Reload Page
          </Button>
        </Box>
      </Box>
    </Box>
  );
};

export default RouteErrorBoundary;
