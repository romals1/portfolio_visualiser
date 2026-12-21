import { useEffect, useMemo, useState } from 'react'
import { AuthScreen } from './components/AuthScreen'
import { Dashboard } from './components/Dashboard'
import { clearCache, cloudStore, localStore } from './lib/store'
import { supabase } from './lib/supabase'

interface Account {
  id: string
  email: string
}

// The last signed-in account, so a returning user sees their cached portfolio before auth resolves.
const LAST_ACCOUNT = 'pv:account'

function readAccount(): Account | null {
  try {
    const raw = localStorage.getItem(LAST_ACCOUNT)
    return raw ? (JSON.parse(raw) as Account) : null
  } catch {
    return null
  }
}

export default function App() {
  if (!supabase) return <LocalApp />
  return <CloudApp />
}

function LocalApp() {
  const store = useMemo(() => localStore(), [])
  return <Dashboard store={store} user="local" email={null} onSignOut={null} />
}

function CloudApp() {
  const client = supabase!
  // undefined: not known yet (and nothing cached); null: signed out.
  const [account, setAccount] = useState<Account | null | undefined>(() => readAccount() ?? undefined)
  const store = useMemo(() => cloudStore(client), [client])

  useEffect(() => {
    const apply = (session: { user: { id: string; email?: string } } | null) => {
      if (session) {
        const next = { id: session.user.id, email: session.user.email ?? '' }
        localStorage.setItem(LAST_ACCOUNT, JSON.stringify(next))
        setAccount((prev) => (prev?.id === next.id && prev.email === next.email ? prev : next))
      } else {
        localStorage.removeItem(LAST_ACCOUNT)
        setAccount(null)
      }
    }
    void client.auth.getSession().then(({ data }) => apply(data.session))
    const { data } = client.auth.onAuthStateChange((_event, session) => apply(session))
    return () => data.subscription.unsubscribe()
  }, [client])

  if (account === undefined) return null
  if (account === null) return <AuthScreen client={client} />

  const signOut = async () => {
    clearCache(account.id)
    await client.auth.signOut()
  }
  return <Dashboard key={account.id} store={store} user={account.id} email={account.email} onSignOut={signOut} />
}
