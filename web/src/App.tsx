import { ApiAccess } from './pages/ApiAccess';
import { useEffect, useState } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { api } from './lib/api';
import { ws } from './lib/ws';
import { Shell } from './components/layout/Shell';
import { Login } from './pages/Login';
import { Dashboard } from './pages/Dashboard';
import { NewServer } from './pages/NewServer';
import { ServerPage } from './pages/server/ServerPage';
import { RemotePlay } from './pages/RemotePlay';
import { System } from './pages/System';
import { Ports } from './pages/Ports';
import { Storage } from './pages/Storage';
import { Notifications } from './pages/Notifications';
import { Spinner } from './components/ui';
import { Account } from './pages/Account';
import { Users } from './pages/Users';
import { Audit } from './pages/Audit';
import { MeContext, type Me } from './lib/me';

type Status = { setupRequired: boolean; user: string | null; owner?: boolean; role?: string; scopes?: string[]; servers?: string[] | null };
type Auth = { loading: true } | ({ loading: false } & Status);

/** Only send people to pages they may open. */
function Gate({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return ok ? <>{children}</> : <Navigate to="/" replace />;
}

export default function App() {
  const [auth, setAuth] = useState<Auth>({ loading: true });

  const refresh = () =>
    api
      .get<Status>('/api/auth/status')
      .then((r) => setAuth({ loading: false, ...r }))
      .catch(() => setAuth({ loading: false, setupRequired: false, user: null }));

  useEffect(() => {
    refresh();
    const h = () => setAuth((a) => (a.loading ? a : { ...a, user: null }));
    window.addEventListener('mcsm:unauthorized', h);
    return () => window.removeEventListener('mcsm:unauthorized', h);
  }, []);

  useEffect(() => {
    if (!auth.loading && auth.user) ws.start();
    else ws.stop();
  }, [auth]);

  if (auth.loading)
    return (
      <div className="flex h-full items-center justify-center text-muted">
        <Spinner className="size-5 animate-spin" />
      </div>
    );
  if (!auth.user) return <Login setupRequired={auth.setupRequired} onDone={() => refresh()} />;

  const me: Me = { user: auth.user, owner: !!auth.owner, role: auth.role ?? 'viewer', scopes: auth.scopes ?? [], servers: auth.servers };
  const can = (scope: string) => me.owner || me.scopes.includes(scope);

  return (
    <MeContext.Provider value={me}>
    <Routes>
      <Route element={<Shell user={auth.user} onLogout={() => setAuth({ loading: false, setupRequired: false, user: null })} />}>
        <Route index element={<Dashboard />} />
        <Route path="new" element={<Gate ok={can('servers:create')}><NewServer /></Gate>} />
        <Route path="servers/:id/*" element={<ServerPage />} />
        <Route path="remote" element={<Gate ok={can('network:read')}><RemotePlay /></Gate>} />
        <Route path="ports" element={<Gate ok={can('network:read')}><Ports /></Gate>} />
        <Route path="storage" element={<Gate ok={can('system:read')}><Storage /></Gate>} />
        <Route path="notifications" element={<Gate ok={me.owner}><Notifications /></Gate>} />
        <Route path="system" element={<Gate ok={can('system:read')}><System /></Gate>} />
        <Route path="account" element={<Account />} />
        <Route path="users" element={<Gate ok={me.owner}><Users /></Gate>} />
        <Route path="audit" element={<Gate ok={me.owner}><Audit /></Gate>} />
        <Route path="api-access" element={<Gate ok={me.owner}><ApiAccess /></Gate>} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
    </MeContext.Provider>
  );
}
