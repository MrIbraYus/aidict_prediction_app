'use client'
import { useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { unreadSummary } from '@/lib/actions'
import { toast } from '../ui/overlay'

const SOUND: Record<string, string> = { system: 'system-alert', prediction: 'new-prediction', kickoff: 'kickoff-soon', live: 'match-live', goal: 'goal', finished: 'match-finished', settled: 'prediction-settled' }

/** One shared player. Browsers only allow sound after a tap, so the first tap anywhere "unlocks" it (silently). */
let player: HTMLAudioElement | null = null
let unlocked = false
function unlockAudio() {
  if (unlocked) return
  unlocked = true
  player ??= new Audio('/sounds/system-alert.wav')
  player.muted = true
  void player
    .play()
    .then(() => {
      player!.pause()
      player!.currentTime = 0
      player!.muted = false
    })
    .catch(() => {
      unlocked = false // try again on the next tap
      player!.muted = false
    })
}
function playSound(category: string) {
  let pref = { on: true, volume: 0.7 }
  try {
    pref = { ...pref, ...JSON.parse(localStorage.getItem('aidict.sound') ?? '{}') }
  } catch {}
  if (!pref.on) return
  player ??= new Audio()
  player.src = `/sounds/${SOUND[category] ?? 'system-alert'}.wav`
  player.volume = pref.volume
  player.muted = false
  void player.play().catch(() => undefined) // still blocked if the page has never been tapped
}

/**
 * Watches the inbox and, on a new notification, plays its sound (per Settings), shows a toast and refreshes badges.
 * Members: every 45 s while Aidict is on screen. Admins: every 20 s, and also while Aidict is in a background tab,
 * so a new sign-up is heard while working elsewhere. The tab title shows the unread count while hidden.
 */
export function NotificationWatcher({ initial, admin = false }: { initial: number; admin?: boolean }) {
  const router = useRouter()
  const last = useRef(initial)
  const unseen = useRef(0)
  useEffect(() => {
    last.current = initial
  }, [initial])

  useEffect(() => {
    const events = ['pointerdown', 'keydown', 'touchstart'] as const
    const onGesture = () => {
      unlockAudio()
      if (unlocked) events.forEach((e) => window.removeEventListener(e, onGesture))
    }
    events.forEach((e) => window.addEventListener(e, onGesture, { passive: true }))
    return () => events.forEach((e) => window.removeEventListener(e, onGesture))
  }, [])

  useEffect(() => {
    let stopped = false
    const setBadge = (n: number) => {
      const clean = document.title.replace(/^\(\d+\)\s/, '')
      const next = n > 0 ? `(${n}) ${clean}` : clean
      if (document.title !== next) document.title = next
    }
    // Page refreshes reset the title; keep the "(n)" prefix while there are unseen alerts.
    const keepBadge = new MutationObserver(() => unseen.current > 0 && setBadge(unseen.current))
    keepBadge.observe(document.head, { childList: true, subtree: true, characterData: true })
    const tick = async () => {
      const visible = document.visibilityState === 'visible'
      if (stopped || (!visible && !admin)) return
      try {
        const s = await unreadSummary()
        if (s.count > last.current && s.latest) {
          playSound(s.latest.category)
          toast({ title: s.latest.title, body: 'Open Notifications to read it.', tone: 'info' })
          if (!visible) {
            unseen.current += s.count - last.current
            setBadge(unseen.current)
          }
          router.refresh()
        }
        last.current = s.count
      } catch {
        /* offline or signed out: try again next tick */
      }
    }
    const t = setInterval(tick, admin ? 20_000 : 45_000)
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return
      if (unseen.current) {
        unseen.current = 0
        setBadge(0)
      }
      void tick()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      stopped = true
      keepBadge.disconnect()
      clearInterval(t)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [router, admin])
  return null
}
