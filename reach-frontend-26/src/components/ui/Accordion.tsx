import React, { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from './cn';

export interface AccordionEntry {
  id: string;
  title: string;
  meta?: string;
  content: React.ReactNode;
}

export interface AccordionProps {
  items: AccordionEntry[];
  defaultOpenId?: string | null;
  className?: string;
}

export const Accordion: React.FC<AccordionProps> = ({
  items,
  defaultOpenId = null,
  className,
}) => {
  const [openId, setOpenId] = useState<string | null>(defaultOpenId);

  return (
    <div className={cn('border border-[var(--border-default)] divide-y divide-[var(--border-default)]', className)}>
      {items.map((item) => {
        const isOpen = openId === item.id;
        return (
          <div key={item.id} className="bg-[var(--color-base)]">
            <button
              type="button"
              aria-expanded={isOpen}
              aria-controls={`accordion-panel-${item.id}`}
              id={`accordion-trigger-${item.id}`}
              onClick={() => setOpenId(isOpen ? null : item.id)}
              className="w-full min-h-[48px] px-4 py-3 flex items-center justify-between gap-3 text-left cursor-pointer hover:bg-[var(--color-support)]/40 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--color-accent)]"
            >
              <div className="min-w-0 flex-1">
                <span className="block font-body font-bold text-base text-[var(--text-primary)] leading-snug">
                  {item.title}
                </span>
                {item.meta && (
                  <span className="block font-mono text-xs text-[var(--color-accent)] mt-0.5">
                    {item.meta}
                  </span>
                )}
              </div>
              <ChevronDown
                className={cn(
                  'w-5 h-5 shrink-0 text-[var(--text-secondary)] transition-transform duration-[var(--duration-fast)] motion-reduce:transition-none',
                  isOpen && 'rotate-180 text-[var(--color-accent)]',
                )}
                aria-hidden="true"
              />
            </button>
            {isOpen && (
              <div
                id={`accordion-panel-${item.id}`}
                role="region"
                aria-labelledby={`accordion-trigger-${item.id}`}
                className="px-4 py-3.5 border-t border-[var(--border-default)] bg-[var(--color-support)]/50 text-sm font-body text-[var(--text-secondary)] leading-relaxed"
              >
                {item.content}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};
