import { CheckCircle2, Clock, FlaskConical, ShieldAlert } from 'lucide-react';
import type { ReleaseStatus } from '@/lib/cms/catalog';

const CONFIG: Record<
  ReleaseStatus,
  { label: string; classes: string; icon: typeof CheckCircle2 }
> = {
  available: {
    label: 'Available',
    classes: 'border-[#008673]/25 bg-[#E6F4EE] text-[#005144]',
    icon: CheckCircle2,
  },
  beta: {
    label: 'Beta',
    classes: 'border-[#4F7DFF]/25 bg-[#EFF0FF] text-[#1953D5]',
    icon: FlaskConical,
  },
  roadmap: {
    label: 'Roadmap',
    classes: 'border-border bg-muted text-[#475467]',
    icon: Clock,
  },
  eligibility_gated: {
    label: 'Eligibility-gated',
    classes: 'border-[#9A4430]/25 bg-[#FFEDE9] text-[#5D1807]',
    icon: ShieldAlert,
  },
};

export function StatusBadge({ status }: { status: ReleaseStatus }) {
  const { label, classes, icon: Icon } = CONFIG[status];
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${classes}`}
    >
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}
