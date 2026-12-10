// 複数選べる絞り込み（再生リスト・チャンネル）。開くと候補を名前で検索でき、チェックで選ぶ
import { Check, ChevronDown, Search, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { norm } from '../builder.ts';

export type PickerOption = { value: number; label: string; note?: string };

export function MultiPicker({ label, all, options, value, onChange, hint, verb = 'で絞り込む' }: {
  label: string; // 「再生リスト」など
  all: string; // 何も選ばないときの表示（「すべての再生リスト」）
  options: PickerOption[];
  value: number[];
  onChange: (v: number[]) => void;
  hint?: (n: number) => string; // 下の案内（既定は絞り込みの説明）
  verb?: string; // aria-label の「○○で絞り込む」の部分
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open) return;
    input.current?.focus();
    const onDown = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);
  const chosen = new Set(value);
  const byValue = useMemo(() => new Map(options.map((o) => [o.value, o])), [options]);
  // 選んだものを先に、あとは検索に合うもの
  const shown = useMemo(() => {
    const words = norm(q).split(/\s+/).filter(Boolean);
    const hit = (o: PickerOption) => words.every((w) => norm(o.label).includes(w));
    return [...options.filter((o) => chosen.has(o.value)), ...options.filter((o) => !chosen.has(o.value) && hit(o))];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options, q, value]);
  const toggle = (v: number) => onChange(chosen.has(v) ? value.filter((x) => x !== v) : [...value, v]);
  const summary = value.length === 0 ? all
    : value.length === 1 ? byValue.get(value[0])?.label ?? all
      : `${byValue.get(value[0])?.label ?? ''} ほか ${value.length - 1} 件`;
  return (
    <div ref={box} className="relative min-w-0">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={`${label}${verb}`}
        className="border-input dark:bg-input/30 flex h-9 w-full items-center gap-2 rounded-md border bg-transparent px-3 text-left text-sm shadow-xs"
      >
        <span className="text-muted-foreground shrink-0 text-xs">{label}</span>
        <span className={`min-w-0 flex-1 truncate ${value.length ? 'font-medium' : ''}`}>{summary}</span>
        {value.length > 0 && <span className="bg-primary text-primary-foreground rounded-full px-1.5 text-xs">{value.length}</span>}
        <ChevronDown className="text-muted-foreground size-4 shrink-0" />
      </button>
      {open && (
        <div className="bg-card text-card-foreground absolute z-30 mt-1 w-full min-w-64 rounded-lg border p-2 shadow-lg">
          <div className="relative mb-2">
            <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" aria-hidden />
            <Input ref={input} type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`${label}を検索`} className="pl-8" aria-label={`${label}を検索`} />
          </div>
          <ul className="max-h-72 overflow-y-auto text-sm" role="listbox" aria-multiselectable>
            {shown.map((o) => {
              const on = chosen.has(o.value);
              return (
                <li key={o.value}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={on}
                    onClick={() => toggle(o.value)}
                    className="hover:bg-accent flex w-full items-center gap-2 rounded px-2 py-1.5 text-left"
                  >
                    <span className={`flex size-4 shrink-0 items-center justify-center rounded border ${on ? 'bg-primary border-primary text-primary-foreground' : ''}`}>
                      {on && <Check className="size-3" />}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{o.label}</span>
                    {o.note && <span className="text-muted-foreground shrink-0 text-xs">{o.note}</span>}
                  </button>
                </li>
              );
            })}
            {shown.length === 0 && <li className="text-muted-foreground px-2 py-3 text-center">見つかりません</li>}
          </ul>
          <div className="mt-2 flex items-center gap-2 border-t pt-2">
            <span className="text-muted-foreground flex-1 text-xs">{hint ? hint(value.length) : value.length ? `${value.length} 件を選択（どれかに当てはまる曲）` : '選ばなければすべて'}</span>
            <Button size="sm" variant="ghost" disabled={!value.length} onClick={() => onChange([])}>
              <X />クリア
            </Button>
            <Button size="sm" onClick={() => setOpen(false)}>閉じる</Button>
          </div>
        </div>
      )}
    </div>
  );
}

export type SingleOption = { value: string; label: string; group?: string; note?: string };

/**
 * 1つだけ選ぶ、検索できる選択欄（再生リスト・チャンネル・項目を選ぶところで使う）。
 * 開くと上の入力欄で候補を絞り込める。group を付けた候補は、見出しごとにまとめて表示する。
 */
export function SearchSelect({ label, placeholder, options, value, onChange, disabled, className }: {
  label: string; // aria-label と検索欄の案内
  placeholder: string; // 何も選んでいないときの表示
  options: SingleOption[];
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open) return;
    input.current?.focus();
    const onDown = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);
  const current = options.find((o) => o.value === value);
  const shown = useMemo(() => {
    const words = norm(q).split(/\s+/).filter(Boolean);
    return options.filter((o) => words.every((w) => norm(`${o.label} ${o.group || ''}`).includes(w)));
  }, [options, q]);
  const pick = (v: string) => {
    onChange(v);
    setOpen(false);
    setQ('');
  };
  let lastGroup: string | undefined;
  return (
    <div ref={box} className={`relative min-w-0 ${className || ''}`}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={label}
        className="border-input dark:bg-input/30 flex h-8 w-full items-center gap-2 rounded-md border bg-transparent px-3 text-left text-sm shadow-xs disabled:opacity-50"
      >
        <span className={`min-w-0 flex-1 truncate ${current ? '' : 'text-muted-foreground'}`}>{current?.label ?? placeholder}</span>
        <ChevronDown className="text-muted-foreground size-4 shrink-0" />
      </button>
      {open && (
        <div className="bg-card text-card-foreground absolute z-30 mt-1 w-full min-w-64 rounded-lg border p-2 shadow-lg">
          <div className="relative mb-2">
            <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" aria-hidden />
            <Input ref={input} type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`${label}を検索`} className="pl-8" aria-label={`${label}を検索`} />
          </div>
          <ul className="max-h-72 overflow-y-auto text-sm" role="listbox">
            {shown.map((o) => {
              const head = o.group && o.group !== lastGroup ? o.group : null;
              lastGroup = o.group;
              return (
                <li key={o.value}>
                  {head && <div className="text-muted-foreground px-2 pt-2 pb-1 text-xs font-medium">{head}</div>}
                  <button
                    type="button"
                    role="option"
                    aria-selected={o.value === value}
                    onClick={() => pick(o.value)}
                    className="hover:bg-accent aria-selected:bg-secondary flex w-full items-center gap-2 rounded px-2 py-1.5 text-left"
                  >
                    <span className="min-w-0 flex-1 truncate">{o.label}</span>
                    {o.note && <span className="text-muted-foreground shrink-0 text-xs">{o.note}</span>}
                    {o.value === value && <Check className="size-4 shrink-0" />}
                  </button>
                </li>
              );
            })}
            {shown.length === 0 && <li className="text-muted-foreground px-2 py-3 text-center">見つかりません</li>}
          </ul>
        </div>
      )}
    </div>
  );
}
