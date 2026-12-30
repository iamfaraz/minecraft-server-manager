import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import type { InventoryStatus, ServerSummary } from '../lib/types';
import { Spinner } from './ui';
import { useToast } from './Toast';

/** The Blockhost Bridge status for a Bedrock server (shared query, so every notice stays in step). */
export function useBridgeStatus(s: ServerSummary) {
  return useQuery({
    queryKey: ['inventory-status', s.id],
    queryFn: () => api.get<InventoryStatus>(`/api/servers/${s.id}/inventory`),
    refetchInterval: 15_000,
    enabled: s.edition === 'bedrock' && s.installed,
  });
}

/**
 * Install, update or "restart to turn on" notice for the Blockhost Bridge, the script that gives Blockhost inventories,
 * tick timing and entity counts on Bedrock. Renders nothing when the bridge is current and running, or on Java.
 * `why` says what the reader gets from it on the page it is shown on.
 */
export function BridgeNotice({ s, why }: { s: ServerSummary; why?: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const status = useBridgeStatus(s);
  const install = useMutation({
    mutationFn: () => api.post<InventoryStatus>(`/api/servers/${s.id}/inventory/bridge`),
    onSuccess: (st) => {
      qc.setQueryData(['inventory-status', s.id], st);
      toast.success(st.bridge?.running ? 'Installed. Restart the server to turn it on.' : 'Installed. It turns on when the server starts.');
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const bridge = status.data?.bridge;
  if (s.edition !== 'bedrock' || !bridge || (bridge.ready && !bridge.outdated)) return null;

  const updateOnly = bridge.ready && bridge.outdated;
  const title = updateOnly
    ? 'A newer version of the Blockhost Bridge is available'
    : bridge.installed
      ? bridge.running
        ? 'Restart the server to turn on the Blockhost Bridge'
        : 'The Blockhost Bridge turns on when the server starts'
      : 'Install the Blockhost Bridge';
  const body = updateOnly
    ? 'The new version measures the tick rate and counts entities, for finding lag. It takes effect after the next restart.'
    : "Bedrock has no commands for inventories, tick rate or entity counts, so Blockhost adds a script that runs inside this server. Nothing is installed on players' devices.";
  return (
    <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-100">
      <p className="font-medium">{title}</p>
      <p className="mt-1 text-xs text-amber-200/80">
        {body}
        {why ? ` ${why}` : ''}
        {bridge.installed ? '' : ' After installing, restart the server once.'}
      </p>
      {(!bridge.installed || bridge.outdated) && (
        <button className="btn-primary btn-sm mt-3" disabled={install.isPending} onClick={() => install.mutate()}>
          {install.isPending && <Spinner />}
          {bridge.installed ? 'Update the Bridge' : 'Install the Bridge'}
        </button>
      )}
    </div>
  );
}
