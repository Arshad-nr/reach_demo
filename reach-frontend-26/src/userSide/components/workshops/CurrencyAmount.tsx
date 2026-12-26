import React from 'react';
import { cn } from '../../../components/ui/cn';

export interface CurrencyAmountProps {
  paise: number;
  className?: string;
  showDecimals?: boolean;
}

// Hoisted singleton formatters (avoids constructing Intl.NumberFormat per price badge per render!)
const INR_INT_FORMATTER = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const INR_DEC_FORMATTER = new Intl.NumberFormat('en-IN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/**
 * Renders Indian Rupee amounts with a crisp sans-serif `₹` symbol + tabular numerals
 * (avoiding Space Mono's cramped/distorted `₹` glyph across all workshop screens).
 */
export const CurrencyAmount: React.FC<CurrencyAmountProps> = React.memo(
  ({ paise, className, showDecimals = false }) => {
    const safePaise = Number.isFinite(paise) ? paise : 0;
    const rupees = safePaise / 100;
    const hasFraction = showDecimals || Math.abs(safePaise % 100) !== 0;
    const formatted = hasFraction
      ? INR_DEC_FORMATTER.format(rupees)
      : INR_INT_FORMATTER.format(rupees);

    return (
      <span className={cn('inline-flex items-baseline font-body tabular-nums whitespace-nowrap', className)}>
        <span className="font-sans font-semibold mr-[0.06em]" aria-hidden="true">
          ₹
        </span>
        <span className="sr-only">INR </span>
        <span>{formatted}</span>
      </span>
    );
  },
);

CurrencyAmount.displayName = 'CurrencyAmount';
