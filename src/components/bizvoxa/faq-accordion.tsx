import { ChevronDown } from 'lucide-react';
import type { FaqItem } from '@/lib/cms/catalog';

export function FaqAccordion({ items }: { items: readonly FaqItem[] }) {
  return (
    <div className="divide-y divide-border rounded-xl border border-border bg-card">
      {items.map((item) => (
        <details key={item.id} className="group px-5 py-4">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-left text-[15px] font-semibold text-[#101828] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#008673]">
            <span>{item.question}</span>
            <ChevronDown
              className="h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-150 group-open:rotate-180"
              aria-hidden="true"
            />
          </summary>
          <p className="mt-3 text-sm leading-6 text-[#475467]">{item.answer}</p>
        </details>
      ))}
    </div>
  );
}
