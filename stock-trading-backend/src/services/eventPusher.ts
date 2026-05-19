import type { RealtimeEvent } from '../types/index.js'

const REALTIME_URL = 'http://localhost:3001'

export async function pushEvent(event: RealtimeEvent): Promise<void> {
  try {
    await fetch(`${REALTIME_URL}/internal/event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(event),
    })
  } catch {
    // 实时服务不可用时静默忽略，不阻塞撮合
  }
}

export async function pushEvents(events: RealtimeEvent[]): Promise<void> {
  await Promise.all(events.map((e) => pushEvent(e)))
}

export async function fetchSimTimestamp(): Promise<number> {
  try {
    const res = await fetch(`${REALTIME_URL}/internal/timestamp`)
    if (!res.ok) return Date.now()
    const data = await res.json() as { timestamp: string }
    if (!data.timestamp) return Date.now()
    const ms = Date.parse(data.timestamp.replace(' ', 'T'))
    return isNaN(ms) ? Date.now() : ms
  } catch {
    return Date.now()
  }
}
