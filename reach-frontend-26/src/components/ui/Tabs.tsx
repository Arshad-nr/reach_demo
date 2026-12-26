import React, { useRef } from 'react';
import { cn } from './cn';

export interface TabItem<T extends string> {
  value: T;
  label: string;
}

export interface TabsProps<T extends string> {
  items: readonly TabItem<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  idPrefix?: string;
  className?: string;
}

export function Tabs<T extends string>({
  items,
  value,
  onChange,
  ariaLabel,
  idPrefix = 'tab',
  className,
}: TabsProps<T>) {
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex = -1;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % items.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + items.length) % items.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = items.length - 1;
    if (nextIndex === -1) return;
    event.preventDefault();
    onChange(items[nextIndex].value);
    buttonRefs.current[nextIndex]?.focus();
  };

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={cn(
        'flex overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden border border-[var(--border-default)] bg-[var(--color-support)]',
        className,
      )}
    >
      {items.map((item, index) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            ref={(el) => {
              buttonRefs.current[index] = el;
            }}
            id={`${idPrefix}-${item.value}`}
            type="button"
            role="tab"
            aria-selected={active}
            aria-controls={`${idPrefix}-panel-${item.value}`}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(item.value)}
            onKeyDown={(event) => handleKeyDown(event, index)}
            className={cn(
              'min-h-[44px] px-2 sm:px-4 py-2.5 shrink-0 flex-1 whitespace-nowrap rounded-none font-mono text-[11px] sm:text-xs uppercase tracking-normal sm:tracking-wider cursor-pointer border-r border-[var(--border-default)] last:border-r-0',
              active
                ? 'bg-[var(--color-primary)] text-[var(--color-light)] font-bold'
                : 'bg-[var(--color-support)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
              'focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--color-accent)]',
            )}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
