import { useState } from 'react';
import { IconArchive, IconGroup, IconCheck, IconPlus, IconTrash, IconX } from '@/design/icons';
import { useT } from '@/hooks/useI18n';
import { groupOps, useBubbleGroups, type BubbleGroup } from '@/hooks/useBubbleGroups';
import { PopoverMenu } from './AgentOptionsMenu';

/** Etiqueta de grupo: ícono + nombre. Los grupos no llevan color. */
export function GroupChip({ group, onClick, title }: { group: BubbleGroup; onClick?: () => void; title?: string }) {
  const style = { maxWidth: 180 };
  const body = (<>
    <IconGroup size={11} strokeWidth={2.4} style={{ flex: 'none' }}/>
    <span className="eco-truncate">{group.name}</span>
  </>);
  return onClick
    ? <button type="button" className="eco-chip eco-chip--sm eco-groupchip" style={{ ...style, border: 0, cursor: 'pointer', font: 'inherit' }} title={title ?? group.name} onClick={onClick}>{body}</button>
    : <span className="eco-chip eco-chip--sm eco-groupchip" style={style} title={title ?? group.name}>{body}</span>;
}

/** Campo para crear un grupo; Enter lo crea, Escape cancela. */
function NewGroupField({ onCreate, onCancel }: { onCreate: (name: string) => void; onCancel: () => void }) {
  const tr = useT();
  return (
    <input
      autoFocus
      className="eco-field eco-field--sm"
      style={{ margin: '2px 4px 4px', width: 'calc(100% - 8px)' }}
      placeholder={tr('group.new_placeholder')}
      aria-label={tr('group.new')}
      maxLength={80}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          const name = e.currentTarget.value.trim();
          if (name) onCreate(name); else onCancel();
        }
        if (e.key === 'Escape') onCancel();
      }}
      onBlur={onCancel}
    />
  );
}

/** Bloque "Grupo" de los menús de un agente: elegir, crear o quitar. */
export function GroupMenuSection({ groupId, onSelect }: {
  groupId?: string;
  onSelect: (groupId: string | undefined) => void;
}) {
  const tr = useT();
  const { active, add, byId } = useBubbleGroups();
  const [creating, setCreating] = useState(false);
  // Un agente desarchivado suelto puede seguir en un grupo archivado: se lista igual.
  const current = byId(groupId);
  const list = current && current.archived ? [current, ...active] : active;
  return (
    <>
      <div className="eco-eyebrow eco-eyebrow--sm eco-menu__label">{tr('group.label')}</div>
      {list.map((g) => {
        const on = g.id === groupId;
        return (
          <button key={g.id} type="button" role="menuitemradio" aria-checked={on}
            className="eco-menu__item" onClick={() => onSelect(on ? undefined : g.id)}>
            <IconGroup size={13} strokeWidth={2.2} style={{ flex: 'none' }}/>
            <span className="eco-truncate eco-grow">{g.name}</span>
            {on && <IconCheck size={14}/>}
          </button>
        );
      })}
      {creating ? (
        <NewGroupField
          onCancel={() => setCreating(false)}
          onCreate={(name) => { setCreating(false); onSelect(add(name).id); }}
        />
      ) : (
        <button type="button" role="menuitem" className="eco-menu__item" onClick={() => setCreating(true)}>
          <IconPlus size={15}/> <span className="eco-muted">{tr('group.new')}</span>
        </button>
      )}
      {groupId && (
        <button type="button" role="menuitem" className="eco-menu__item" onClick={() => onSelect(undefined)}>
          <IconX size={15}/> <span className="eco-muted">{tr('group.none')}</span>
        </button>
      )}
    </>
  );
}

/** Nombre de un grupo, editable en línea. */
export function GroupEditor({ group }: { group: BubbleGroup }) {
  const tr = useT();
  const { update } = useBubbleGroups();
  return (
    <>
      <input
        key={group.name}
        className="eco-field eco-field--sm"
        style={{ margin: '4px 4px 8px', width: 'calc(100% - 8px)' }}
        defaultValue={group.name}
        aria-label={tr('group.name')}
        maxLength={80}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') e.currentTarget.blur(); }}
        onBlur={(e) => {
          const name = e.currentTarget.value.trim();
          if (name && name !== group.name) update(group.id, { name });
        }}
      />
    </>
  );
}

/** Menú de un grupo: renombrar, archivar todo o disolverlo. */
export function GroupOptionsMenu({ anchor, group, count, onClose }: {
  anchor: HTMLElement | null;
  group: BubbleGroup;
  /** Agentes vivos del grupo (para el texto de confirmación). */
  count: number;
  onClose: () => void;
}) {
  const tr = useT();
  const [confirm, setConfirm] = useState<'archive' | 'dissolve' | null>(null);
  return (
    <PopoverMenu anchor={anchor} onClose={onClose} minWidth={236}>
      <div className="eco-eyebrow eco-eyebrow--sm eco-menu__label">{tr('group.label')}</div>
      <GroupEditor group={group}/>
      <div className="eco-menu__sep"/>
      {confirm === 'archive' ? (
        <button type="button" role="menuitem" className="eco-menu__item eco-menu__item--danger"
          onClick={() => { onClose(); groupOps().archive(group.id); }}>
          <IconArchive size={15}/> {tr(count === 1 ? 'group.archive_confirm_one' : 'group.archive_confirm_many', { n: count })}
        </button>
      ) : (
        <button type="button" role="menuitem" className="eco-menu__item" onClick={() => setConfirm('archive')}>
          <IconArchive size={15}/> {tr('group.archive')}
        </button>
      )}
      {confirm === 'dissolve' ? (
        <button type="button" role="menuitem" className="eco-menu__item eco-menu__item--danger"
          onClick={() => { onClose(); groupOps().dissolve(group.id); }}>
          <IconTrash size={15}/> {tr('group.dissolve_confirm')}
        </button>
      ) : (
        <button type="button" role="menuitem" className="eco-menu__item" onClick={() => setConfirm('dissolve')}>
          <IconTrash size={15}/> {tr('group.dissolve')}
        </button>
      )}
    </PopoverMenu>
  );
}
