import { useEffect, useState } from 'react';
import { ApiError, post } from '../api';
import { useApp } from '../app-context';
import type { Check } from '../types';
import { AckForm, Checks, ErrorBox, Modal } from './ui';

/** Place a person on a shift: shows every check, asks for reasons for warnings, refuses blocks. */
export function AssignDialog({ shiftId, employeeId, employeeName, title, onClose, onDone }: { shiftId: number; employeeId: number; employeeName: string; title?: string; onClose: () => void; onDone: () => void }) {
  const { toast } = useApp();
  const [checks, setChecks] = useState<Check[] | null>(null);
  const [canOverride, setCanOverride] = useState(false);
  const [acks, setAcks] = useState<Record<string, string>>({});
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    post<{ checks: Check[]; canOverrideHome: boolean }>(`/shifts/${shiftId}/check`, { employeeId }).then((r) => { setChecks(r.checks); setCanOverride(r.canOverrideHome); }).catch(setErr);
  }, [shiftId, employeeId]);
  const blocks = (checks ?? []).filter((c) => c.level === 'block' || (c.level === 'override' && !canOverride));
  const needAck = (checks ?? []).filter((c) => c.level === 'warning' || (c.level === 'override' && canOverride));
  const ready = blocks.length === 0 && needAck.every((c) => acks[c.code]?.trim());
  const go = async () => {
    setBusy(true); setErr(null);
    try {
      await post(`/shifts/${shiftId}/assign`, { employeeId, acks });
      toast(`${employeeName} placed on the shift.`, 'ok');
      onDone();
    } catch (e) {
      if (e instanceof ApiError && e.details?.checks) setChecks(e.details.checks);
      setErr(e);
    } finally { setBusy(false); }
  };
  return (
    <Modal title={title ?? `Place ${employeeName} on this shift`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!checks || !ready || busy} onClick={go}>{blocks.length ? 'Cannot be placed' : needAck.length ? 'Confirm and place' : 'Place on shift'}</button></>}>
      <ErrorBox error={err} />
      {checks === null ? <p>Checking…</p> : (
        <>
          <Checks checks={checks} />
          {blocks.length === 0 && <AckForm items={needAck} acks={acks} setAcks={setAcks} />}
        </>
      )}
    </Modal>
  );
}
