'use client'
import { useCallback, useEffect, useState } from 'react'
import { Bell, BellOff, Send, Share, SquarePlus } from 'lucide-react'
import { removePushSubscription, savePushSubscription, sendTestPush } from '@/lib/push-actions'
import { Button } from '../ui/primitives'
import { toast } from '../ui/overlay'

const VAPID_PUBLIC_KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? ''

type State = 'loading' | 'ios-install' | 'unsupported' | 'denied' | 'off' | 'on' | 'unavailable'

function isIOS() {
  const ua = navigator.userAgent
  return /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) // iPadOS reports a Mac
}
function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true
}
function pushSupported() {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
}
function keyBytes(base64url: string) {
  const pad = '='.repeat((4 - (base64url.length % 4)) % 4)
  const raw = atob((base64url + pad).replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(raw, (c) => c.charCodeAt(0))
}
async function registration() {
  return (await navigator.serviceWorker.getRegistration('/')) ?? (await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }))
}
async function subscribe() {
  const reg = await registration()
  await navigator.serviceWorker.ready
  const existing = await reg.pushManager.getSubscription()
  const sub = existing ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(VAPID_PUBLIC_KEY) }))
  return savePushSubscription(sub.toJSON())
}

/**
 * Phone notifications for this device. iPhone: only works in the Home Screen app (iOS 16.4+), so Safari visitors get
 * Share → Add to Home Screen steps first. Permission is only ever requested from the button tap, never on load.
 */
export function PushSettings() {
  const [state, setState] = useState<State>('loading')
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async () => {
    if (!VAPID_PUBLIC_KEY) return setState('unavailable')
    if (isIOS() && !isStandalone()) return setState('ios-install')
    if (!pushSupported()) return setState('unsupported')
    if (Notification.permission === 'denied') return setState('denied')
    const reg = await navigator.serviceWorker.getRegistration('/')
    const sub = await reg?.pushManager.getSubscription()
    if (Notification.permission === 'granted' && sub) {
      setState('on')
      void savePushSubscription(sub.toJSON()) // keeps this device linked to whoever is signed in now
    } else setState('off')
  }, [])

  useEffect(() => {
    void refresh()
    if (!('serviceWorker' in navigator)) return
    const onMessage = (e: MessageEvent) => {
      if (e.data?.type === 'aidict:push-resubscribe' && Notification.permission === 'granted') void subscribe().then(() => refresh())
    }
    navigator.serviceWorker.addEventListener('message', onMessage)
    return () => navigator.serviceWorker.removeEventListener('message', onMessage)
  }, [refresh])

  const turnOn = async () => {
    // First thing in the tap handler: iOS only shows the prompt for a direct user gesture.
    const permission = await Notification.requestPermission()
    if (permission !== 'granted') {
      setState(permission === 'denied' ? 'denied' : 'off')
      return
    }
    setBusy(true)
    try {
      const r = await subscribe()
      if (!r.ok) throw new Error(r.error)
      setState('on')
      toast({ title: 'Notifications are on for this device', tone: 'success' })
    } catch (e) {
      toast({ title: 'Notifications not turned on', body: e instanceof Error ? e.message : 'Please try again.', tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const turnOff = async () => {
    setBusy(true)
    try {
      const sub = await (await navigator.serviceWorker.getRegistration('/'))?.pushManager.getSubscription()
      if (sub) {
        await removePushSubscription(sub.endpoint)
        await sub.unsubscribe()
      }
      setState('off')
      toast({ title: 'Notifications turned off for this device', tone: 'success' })
    } finally {
      setBusy(false)
    }
  }

  const test = async () => {
    setBusy(true)
    const r = await sendTestPush()
    setBusy(false)
    toast(r.ok ? { title: 'Test sent', body: 'It should appear in a few seconds.', tone: 'success' } : { title: 'Test not sent', body: r.error, tone: 'error' })
  }

  return (
    <div className="rounded-xl border border-line bg-surface-1 p-4">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand-fg">
          {state === 'on' ? <Bell className="size-[18px]" /> : <BellOff className="size-[18px]" />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[13.5px] font-bold text-fg">Phone notifications</div>
          {state === 'loading' && <p className="text-[12.5px] text-fg-3">Checking this device…</p>}
          {state === 'on' && <p className="text-[12.5px] text-fg-3">On for this device. Alerts arrive even when Aidict is closed.</p>}
          {state === 'off' && <p className="text-[12.5px] text-fg-3">Get alerts on this device even when Aidict is closed.</p>}
          {state === 'unavailable' && <p className="text-[12.5px] text-fg-3">Phone notifications are not available yet.</p>}
          {state === 'unsupported' && (
            <p className="text-[12.5px] text-fg-3">
              This browser cannot receive notifications. On iPhone, update to iOS 16.4 or later and open Aidict from your Home Screen. On Android, use Chrome.
            </p>
          )}
          {state === 'denied' && (
            <p className="text-[12.5px] text-fg-3">
              Notifications are blocked for Aidict. On iPhone: Settings → Notifications → Aidict → Allow Notifications. On Android: tap the lock next to the address → Permissions → Notifications. Then come back here.
            </p>
          )}
          {state === 'ios-install' && (
            <div className="mt-1 space-y-2 text-[12.5px] text-fg-2">
              <p className="text-fg-3">On iPhone, notifications only work from the Aidict app on your Home Screen:</p>
              <ol className="space-y-1.5">
                <li className="flex items-start gap-2">
                  <span className="num flex size-5 shrink-0 items-center justify-center rounded-full bg-surface-3 text-[11px] font-bold">1</span>
                  <span>Tap the <Share className="inline size-4 align-[-3px]" aria-hidden /> <b>Share</b> button in Safari</span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="num flex size-5 shrink-0 items-center justify-center rounded-full bg-surface-3 text-[11px] font-bold">2</span>
                  <span>Choose <SquarePlus className="inline size-4 align-[-3px]" aria-hidden /> <b>Add to Home Screen</b></span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="num flex size-5 shrink-0 items-center justify-center rounded-full bg-surface-3 text-[11px] font-bold">3</span>
                  <span>Open <b>Aidict</b> from your Home Screen and turn notifications on here</span>
                </li>
              </ol>
            </div>
          )}
          {(state === 'off' || state === 'on') && (
            <div className="mt-3 flex flex-wrap gap-2">
              {state === 'off' ? (
                <Button size="sm" variant="primary" loading={busy} onClick={turnOn}>
                  <Bell className="size-3.5" /> Turn on notifications
                </Button>
              ) : (
                <>
                  <Button size="sm" variant="outline" loading={busy} onClick={test}>
                    <Send className="size-3.5" /> Send a test
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={turnOff}>
                    <BellOff className="size-3.5" /> Turn off
                  </Button>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
