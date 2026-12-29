import { useState, type FormEvent, type ReactNode } from 'react';
import { parseMoneyToCents, type LedgerData } from '../domain';
import { Button, Field, inputClass, Modal } from './components';
import { useLedger } from './context';

export const field = (form: FormData, key: string) => String(form.get(key) ?? '').trim();
export const cents = (form: FormData, key: string) => parseMoneyToCents(field(form, key));

export function NumberInput({ name, label, value, min = 0, integer = false }: {
  name: string; label: string; value?: number; min?: number; integer?: boolean;
}) {
  return <Field label={label}><input className={inputClass} name={name} type="number" min={min} step={integer ? 1 : '0.01'} required defaultValue={value} /></Field>;
}

export function CardEntry({ title, close, build, children }: {
  title: string; close: () => void; build: (form: FormData) => LedgerData; children: ReactNode;
}) {
  const { updateData, notify } = useLedger();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      await updateData(build(new FormData(event.currentTarget)));
      notify(`${title}已保存`);
      close();
    } catch (reason) { setError(reason instanceof Error ? reason.message : '保存失败'); }
    finally { setBusy(false); }
  }
  return <Modal title={title} onClose={close} wide><form onSubmit={save}>
    <div className="grid gap-4 sm:grid-cols-2">{children}</div>
    {error && <p role="alert" className="mt-4 text-sm font-bold text-red-700">{error}</p>}
    <div className="mt-5 flex justify-end gap-2"><Button type="button" variant="ghost" onClick={close}>取消</Button>
      <Button type="submit" disabled={busy}>保存</Button></div>
  </form></Modal>;
}
