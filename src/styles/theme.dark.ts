import { createTheme } from '@mui/material/styles';
import baseTheme from './theme';

const darkTheme = createTheme({
  ...baseTheme,
  palette: {
    ...baseTheme.palette,
    mode: 'dark',
    semantic: {
      ...baseTheme.palette.semantic,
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

export default darkTheme;
