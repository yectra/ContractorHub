import type { Theme } from '@mui/material/styles';
import adminDarkTheme from './theme.admin.dark';
import adminTheme from './theme.admin';
import darkTheme from './theme.dark';
import defaultTheme from './theme';
import publicTheme from './theme.public';

export const themeVariants = {
  default: defaultTheme,
  admin: adminTheme,
  dark: darkTheme,
  public: publicTheme,
  adminDark: adminDarkTheme,
} satisfies Record<string, Theme>;

export type ThemeVariant = keyof typeof themeVariants;

export function getTheme(variant: ThemeVariant = 'default'): Theme {
  return themeVariants[variant] ?? themeVariants.default;
}
