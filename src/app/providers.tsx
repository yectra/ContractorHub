import { CssBaseline, ThemeProvider } from '@mui/material';
import type { PropsWithChildren } from 'react';
import { getTheme, type ThemeVariant } from '../styles/themes';

export type ProvidersProps = PropsWithChildren<{
  themeVariant?: ThemeVariant;
}>;

export default function Providers({
  children,
  themeVariant = 'default',
}: ProvidersProps) {
  return (
    <ThemeProvider theme={getTheme(themeVariant)}>
      <CssBaseline />
      {children}
    </ThemeProvider>
  );
}
