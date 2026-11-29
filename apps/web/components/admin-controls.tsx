'use client'
import { useOptimistic, useState, useTransition } from 'react'
import { setFlag, setSignupLimits, setSignupOpen } from '@/lib/actions'
import { Switch } from './ui/interactive'
import { Button } from './ui/primitives'
import { toast } from './ui/overlay'

export function FlagSwitch({ flag, enabled, label }: { flag: string; enabled: boolean; label: string }) {
  const [on, setOn] = useOptimistic(enabled)
  const [, start] = useTransition()
  return (
    <Switch
      label={label}
      checked={on}
      onChange={(v) =>
        start(async () => {
          setOn(v)
          const r = await setFlag(flag, v)
          toast(r.ok ? { title: `${label} ${v ? 'enabled' : 'disabled'}`, tone: 'success' } : { title: 'Not saved', body: r.error, tone: 'error' })
        })
      }
    />
  )
}

export function SignupSwitch({ open }: { open: boolean }) {
  const [on, setOn] = useOptimistic(open)
  const [, start] = useTransition()
  return (
    <Switch
      label="Allow new sign-ups"
      checked={on}
      onChange={(v) =>
        start(async () => {
          setOn(v)
          const r = await setSignupOpen(v)
          toast(r.ok ? { title: v ? 'Sign-up opened' : 'Sign-up closed', tone: 'success' } : { title: 'Not saved', body: r.error, tone: 'error' })
        })
      }
    />
  )
}

/** One account per phone or computer, and how many new accounts one network may create in 24 hours. */
export function SignupLimitsControl({ initial }: { initial: { one_per_device: boolean; per_network_24h: number } }) {
  const [perDevice, setPerDevice] = useState(initial.one_per_device)
  const [perNetwork, setPerNetwork] = useState(String(initial.per_network_24h))
  const [pending, start] = useTransition()
  const save = (next: { one_per_device: boolean; per_network_24h: number }, done: string) =>
    start(async () => {
      const r = await setSignupLimits(next)
      toast(r.ok ? { title: done, tone: 'success' } : { title: 'Not saved', body: r.error, tone: 'error' })
      if (!r.ok) {
        setPerDevice(initial.one_per_device)
        setPerNetwork(String(initial.per_network_24h))
      }
    })
  const n = Number(perNetwork)
  const valid = Number.isInteger(n) && n >= 1 && n <= 20
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-4">
        <div className="flex-1">
          <div className="text-[13px] font-bold">One account per phone or computer</div>
          <div className="text-[12px] text-fg-3">A device that already created an account sees: &quot;An account has already been created on this device. Please sign in instead.&quot;</div>
        </div>
        <Switch
          label="One account per phone or computer"
          checked={perDevice}
          onChange={(v) => {
            setPerDevice(v)
            save({ one_per_device: v, per_network_24h: valid ? n : initial.per_network_24h }, v ? 'One account per device: on' : 'One account per device: off')
          }}
        />
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <div className="min-w-[200px] flex-1">
          <div className="text-[13px] font-bold">New accounts per network in 24 hours</div>
          <div className="text-[12px] text-fg-3">Phones on mobile data and people sharing Wi-Fi can share one network, so 1 may block some genuine people.</div>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={20}
            value={perNetwork}
            onChange={(e) => setPerNetwork(e.target.value)}
            aria-label="New accounts per network in 24 hours"
            className="num h-9 w-20 rounded-xl border border-line bg-surface-2 px-3 text-[16px] sm:text-[13px]"
          />
          <Button size="sm" variant="outline" loading={pending} disabled={!valid || n === initial.per_network_24h} onClick={() => save({ one_per_device: perDevice, per_network_24h: n }, `Limit set to ${n} per network per day`)}>
            Save
          </Button>
        </div>
      </div>
    </div>
  )
}
