import { Box, IconButton, SvgIcon, Tooltip } from '@mui/material';
import type { ReactNode } from 'react';

type LabelWithInfoProps = {
  label: ReactNode;
  info?: ReactNode;
  ariaLabel?: string;
  'aria-label'?: string;
};

export function LabelWithInfo({ label, info, ariaLabel, 'aria-label': ariaLabelProp }: LabelWithInfoProps) {
  const accessibleLabel =
    ariaLabel?.trim() ||
    ariaLabelProp?.trim() ||
    (typeof label === 'string' && label.trim() ? `${label.trim()} info` : 'field info');

  return (
    <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 1 }}>
      <Box component="span" sx={{ fontWeight: 700 }}>
        {label}
      </Box>

      {info && (
        <Tooltip title={info} arrow describeChild>
          <IconButton
            size="small"
            sx={{
              border: '1px solid',
              padding: 0,
              width: 32,
              height: 32,
              flex: '0 0 auto',
            }}
            aria-label={accessibleLabel}
          >
            <SvgIcon sx={{ fontSize: 14 }}>
              <path d="M11 9h2V7h-2v2zm0 8h2v-6h-2v6z" />
            </SvgIcon>
          </IconButton>
        </Tooltip>
      )}
    </Box>
  );
}
