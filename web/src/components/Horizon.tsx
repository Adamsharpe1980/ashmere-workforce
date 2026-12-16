import { fmtDate, SECTION_NAMES } from '../format';

export interface HorizonSection { section: string; sectionName: string; publishedThrough: string | null; daysAhead: number; required: number; target: string; meets: boolean; firstDraftDate: string | null; method: string }

/** How far ahead each rota section is published, against the four-week minimum. */
export function HorizonBars({ sections }: { sections: HorizonSection[] }) {
  const max = Math.max(42, ...sections.map((s) => s.daysAhead + 1));
  return (
    <div className="hz">
      {sections.map((s) => {
        const pct = Math.max(0, Math.min(100, ((s.daysAhead + 1) / max) * 100));
        const tgt = (s.required / max) * 100;
        const cls = s.meets ? '' : s.daysAhead >= s.required / 2 ? 'short' : 'bad';
        return (
          <div className="hz-row" key={s.section}>
            <span><strong>{SECTION_NAMES[s.section] ?? s.sectionName}</strong></span>
            <div className="hz-bar" title={`Published through ${s.publishedThrough ?? 'nothing yet'}; minimum is ${s.required} days ahead (${s.target})`}>
              <div className={`hz-fill ${cls}`} style={{ width: `${pct}%` }} />
              <div className="hz-target" style={{ left: `${tgt}%` }} />
            </div>
            <span className={`pill ${s.meets ? 'ok' : 'bad'}`}>{s.meets ? `✓ ${s.daysAhead} days` : `✗ ${Math.max(0, s.daysAhead)} of ${s.required} days`}</span>
          </div>
        );
      })}
      <div className="tiny muted">Bar = published through date; black line = four-week minimum ({sections[0] ? fmtDate(sections[0].target) : ''}). Method {sections[0]?.method} (prototype assumption D14).</div>
    </div>
  );
}
