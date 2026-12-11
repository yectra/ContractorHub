import { createTheme } from '@mui/material/styles';
import adminTheme from './theme.admin';

const darkAdminTheme = createTheme({
  ...adminTheme,
  palette: {
    ...adminTheme.palette,
    mode: 'dark',
    appbar: {
      main: '#111827',
      light: '#1f2937',
      dark: '#374151',
    },
    semantic: {
      ...adminTheme.palette.semantic,
      statusChip: {
        background: '#064e3b',
        text: '#a7f3d0',
      },
      actionMenu: {
        icon: '#9ca3af',
        hover: '#1f2937',
      },
      formLabel: {
        text: '#d1d5db',
      },
    },
  },
});

export default darkAdminTheme;
