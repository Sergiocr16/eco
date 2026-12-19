import { useMemo, useState, type JSX } from 'react';
import { useT } from '@/hooks/useI18n';
import { IconArchive, IconGroup, IconRotateCcw, IconSearch, IconTrash, IconX } from '@/design/icons';
import { Btn, Card, IconBtn, IconTile, PageHeader, bubbleLetter } from '@/design/primitives';
import type { Bubble } from '@/lib/types';
import { groupOps, useBubbleGroups, type BubbleGroup } from '@/hooks/useBubbleGroups';
import { archivedWithCategory, categoryOps, useCategories, type Category } from '@/hooks/useCategories';

type Props = {
  bubbles: Bubble[];
  onUnarchive: (id: string) => void;
  onDelete: (id: string) => void;
  onOpen: (id: string) => void;
};

export function ArchivedScreen({ bubbles, onUnarchive, onDelete, onOpen }: Props) {
  const tr = useT();
  const [query, setQuery] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<Bubble | null>(null);

  // Solo archivados, sort por archivedAt desc (más recientes primero).
  const list = useMemo(() => {
    const archived = bubbles.filter((b) => b.archived);
    archived.sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0));
    if (!query.trim()) return archived;
    const q = query.toLowerCase();
    return archived.filter((b) =>
      b.title.toLowerCase().includes(q)
      || (b.workspace ?? '').toLowerCase().includes(q),
    );
  }, [bubbles, query]);

  const { groups } = useBubbleGroups();
  const grouped = groups
    .map((group): { group: BubbleGroup; items: Bubble[] } => ({ group, items: list.filter((b) => b.groupId === group.id) }))
    .filter((g) => g.items.length > 0);
  const inGroup = new Set(grouped.flatMap((g) => g.items.map((b) => b.id)));
  // Una categoría archivada se muestra aunque no le queden agentes: es el único lugar para restaurarla.
  const { archived: archivedCats, remove: removeCategory } = useCategories();
  const taken = new Set(inGroup);
  const byCategory = archivedCats
    .map((cat): { cat: Category; items: Bubble[] } => {
      const items = archivedWithCategory(cat, list).filter((b) => !taken.has(b.id));
      for (const b of items) taken.add(b.id);
      return { cat, items };
    })
    .filter((c) => c.items.length > 0 || !query.trim());
  const loose = list.filter((b) => !taken.has(b.id));
  const blocks = archivedTimeline(grouped, byCategory, loose);
  const renderRow = (b: Bubble) => (
    <ArchivedRow
      key={b.id}
      bubble={b}
      onUnarchive={() => onUnarchive(b.id)}
      onOpen={() => onOpen(b.id)}
      onDelete={() => setConfirmDelete(b)}
    />
  );

  return (
    <div className="eco-page eco-page--scroll">
      <PageHeader
        eyebrow={tr('nav.archived')}
        title={tr('archived.title')}
        sub={tr('archived.sub')}
        actions={bubbles.some((b) => b.archived) || archivedCats.length > 0 ? (
          <label className="eco-inputbar eco-inputbar--on-sheet" style={{ flex: '1 1 240px', maxWidth: 320 }}>
            <IconSearch size={15}/>
            <input
              className="eco-input-bare"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={tr('archived.search_placeholder')}
            />
          </label>
        ) : undefined}
      />

      {/* Una sola línea de tiempo por fecha de archivado (ver archivedTimeline). */}
      {blocks.length === 0 && <Card variant="list"><EmptyState/></Card>}
      {blocks.map((block) => block.kind === 'group' ? (
        <GroupCard key={`g:${block.group.id}:${block.items[0].id}`} group={block.group} items={block.items} renderRow={renderRow}/>
      ) : block.kind === 'category' ? (
        <CategoryCard key={`c:${block.cat.id}:${block.items[0]?.id ?? ''}`} cat={block.cat} items={block.items} renderRow={renderRow}
          onRemove={() => removeCategory(block.cat.id)}/>
      ) : (
        <Card key={`l:${block.items[0].id}`} variant="list">{block.items.map(renderRow)}</Card>
      ))}

      {confirmDelete && (
        <ConfirmDeleteDialog
          bubble={confirmDelete}
          onCancel={() => setConfirmDelete(null)}
          onConfirm={() => { onDelete(confirmDelete.id); setConfirmDelete(null); }}
        />
      )}
    </div>
  );
}

type TimelineBlock =
  | { kind: 'group'; group: BubbleGroup; items: Bubble[]; at: number }
  | { kind: 'category'; cat: Category; items: Bubble[]; at: number }
  | { kind: 'loose'; items: Bubble[]; at: number };

const sameCard = (a: TimelineBlock, b: TimelineBlock) =>
  (a.kind === 'group' && b.kind === 'group' && a.group.id === b.group.id)
  || (a.kind === 'category' && b.kind === 'category' && a.cat.id === b.cat.id)
  || (a.kind === 'loose' && b.kind === 'loose');

// Orden estricto por agente: cada uno va en su fecha de archivado. Una tarjeta de grupo o categoría solo
// junta a los que quedan seguidos, así que un mismo grupo puede aparecer en más de una tarjeta.
function archivedTimeline(
  grouped: { group: BubbleGroup; items: Bubble[] }[],
  byCategory: { cat: Category; items: Bubble[] }[],
  loose: Bubble[],
): TimelineBlock[] {
  const single: TimelineBlock[] = [
    ...grouped.flatMap(({ group, items }) =>
      items.map((b) => ({ kind: 'group' as const, group, items: [b], at: b.archivedAt ?? 0 }))),
    ...byCategory.flatMap(({ cat, items }) => items.length === 0
      ? [{ kind: 'category' as const, cat, items: [], at: cat.archivedAt ?? 0 }]
      : items.map((b) => ({ kind: 'category' as const, cat, items: [b], at: b.archivedAt ?? 0 }))),
    ...loose.map((b) => ({ kind: 'loose' as const, items: [b], at: b.archivedAt ?? 0 })),
  ];
  single.sort((x, y) => y.at - x.at);
  const out: TimelineBlock[] = [];
  for (const block of single) {
    const prev = out[out.length - 1];
    if (prev && sameCard(prev, block)) out[out.length - 1] = { ...prev, items: [...prev.items, ...block.items] };
    else out.push(block);
  }
  return out;
}

function GroupCard({ group, items, renderRow }: { group: BubbleGroup; items: Bubble[]; renderRow: (b: Bubble) => JSX.Element }) {
  const tr = useT();
  return (
    <Card variant="list">
      <div className="eco-row" style={{ minHeight: 0 }}>
        <div className="eco-hstack eco-row__main" style={{ gap: 10 }}>
          <IconGroup size={13} strokeWidth={2.2} style={{ flex: 'none' }}/>
          <span className="eco-row__title eco-truncate">{group.name}</span>
          <span className="eco-sub">
            {tr(items.length === 1 ? 'group.count_one' : 'group.count_many', { n: items.length })}
            {group.archived ? ` · ${tr('group.archived_badge')}` : ''}
          </span>
        </div>
        <div className="eco-row__end">
          <Btn kind="raised" size="sm" icon={IconRotateCcw} title={tr('group.restore_tooltip')}
            onClick={() => groupOps().restore(group.id)}>
            {tr('group.restore')}
          </Btn>
        </div>
      </div>
      {items.map(renderRow)}
    </Card>
  );
}

function CategoryCard({ cat, items, renderRow, onRemove }: {
  cat: Category; items: Bubble[]; renderRow: (b: Bubble) => JSX.Element; onRemove: () => void;
}) {
  const tr = useT();
  return (
    <Card variant="list">
      <div className="eco-row" style={{ minHeight: 0 }}>
        <div className="eco-hstack eco-row__main" style={{ gap: 10 }}>
          <span className="eco-dot eco-dot--lg" style={{ background: cat.color, flex: 'none' }}/>
          <span className="eco-row__title eco-truncate">{cat.name}</span>
          <span className="eco-sub">
            {tr(items.length === 1 ? 'group.count_one' : 'group.count_many', { n: items.length })}
            {` · ${tr('category.archived_badge')}`}
          </span>
        </div>
        <div className="eco-row__end">
          <Btn kind="raised" size="sm" icon={IconRotateCcw} title={tr('category.restore_tooltip')}
            onClick={() => categoryOps().restore(cat.id)}>
            {tr('category.restore')}
          </Btn>
          {items.length === 0 && (
            <IconBtn icon={IconTrash} size={32} className="eco-iconbtn--danger"
              title={tr('settings.categories.delete_tooltip')} onClick={onRemove}/>
          )}
        </div>
      </div>
      {items.map(renderRow)}
    </Card>
  );
}

function EmptyState() {
  const tr = useT();
  return (
    <div className="eco-empty eco-vstack" style={{ alignItems: 'center' }}>
      <IconTile icon={IconArchive} size="lg"/>
      <div className="eco-label">{tr('archived.empty_title')}</div>
      <div className="eco-sub" style={{ maxWidth: 360 }}>{tr('archived.empty_desc')}</div>
    </div>
  );
}

function ArchivedRow({ bubble, onUnarchive, onOpen, onDelete }: {
  bubble: Bubble;
  onUnarchive: () => void;
  onOpen: () => void;
  onDelete: () => void;
}) {
  const tr = useT();
  const stamp = formatArchivedStamp(bubble.archivedAt ?? 0, tr);
  return (
    <div className="eco-row">
      <button
        type="button"
        onClick={onOpen}
        className="eco-hstack eco-row__main"
        style={{
          gap: 14, padding: 0, border: 0, background: 'transparent',
          color: 'inherit', font: 'inherit', textAlign: 'left', cursor: 'pointer',
        }}
      >
        <IconTile>{bubbleLetter(bubble.title)}</IconTile>
        <div className="eco-grow">
          <div className="eco-row__title eco-truncate">{bubble.title}</div>
          <div className="eco-hstack eco-hstack--wrap eco-row__desc" style={{ gap: '2px 10px' }}>
            <span className="eco-mono eco-truncate" style={{ fontSize: 12 }}>{bubble.workspace || '—'}</span>
            {stamp && <span>{stamp}</span>}
          </div>
        </div>
      </button>
      <div className="eco-row__end">
        <Btn kind="raised" size="sm" icon={IconRotateCcw} onClick={onUnarchive} title={tr('archived.unarchive_tooltip')}>
          {tr('archived.unarchive')}
        </Btn>
        <Btn kind="danger" size="sm" icon={IconTrash} onClick={onDelete} title={tr('archived.delete_permanent_tooltip')}>
          {tr('archived.delete_permanent')}
        </Btn>
      </div>
    </div>
  );
}

function ConfirmDeleteDialog({ bubble, onCancel, onConfirm }: {
  bubble: Bubble;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const tr = useT();
  return (
    <div
      role="dialog"
      aria-modal="true"
      className="eco-scrim"
      style={{ zIndex: 230 }}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}
    >
      <div className="eco-dialog eco-dialog--sm eco-dialog--danger" aria-label={tr('archived.delete_confirm_title')}>
        <div className="eco-dialog__head">
          <span className="eco-dialog__tile eco-dialog__tile--danger"><IconTrash size={20}/></span>
          <h2 className="eco-dialog__title">{tr('archived.delete_confirm_title')}</h2>
          <IconBtn icon={IconX} size={32} title={tr('common.cancel')} onClick={onCancel}/>
        </div>
        <div className="eco-dialog__section">
          <div className="eco-label">«{bubble.title}»</div>
          <p className="eco-dialog__body">{tr('archived.delete_confirm_body')}</p>
        </div>
        <div className="eco-dialog__foot">
          <div className="eco-dialog__actions">
            <button type="button" className="eco-btn eco-btn--lg eco-btn--outline" onClick={onCancel}>
              {tr('common.cancel')}
            </button>
            <button type="button" className="eco-btn eco-btn--lg eco-btn--danger-solid" onClick={onConfirm}>
              {tr('archived.delete_permanent')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function formatArchivedStamp(ts: number, tr: (k: string, v?: Record<string, string | number>) => string): string {
  if (!ts) return '';
  const diff = Date.now() - ts;
  const min = Math.floor(diff / 60_000);
  if (min < 1) return tr('archived.archived_just_now');
  if (min < 60) return tr('archived.archived_minutes_ago', { n: min });
  const hr = Math.floor(min / 60);
  if (hr < 24) return tr('archived.archived_hours_ago', { n: hr });
  const d = Math.floor(hr / 24);
  return tr('archived.archived_days_ago', { n: d });
}
