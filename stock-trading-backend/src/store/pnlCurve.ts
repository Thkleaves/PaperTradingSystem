import type { PnlCurveEntry, Stock } from '../types/index.js'
import { getStockByCode, INITIAL_BALANCE, INITIAL_STOCK_SHARES } from '../types/index.js'
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { usersStore } from './users.js'
import { positionsStore } from './positions.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const STOCKS_DIR = join(__dirname, '..', '..', 'data', 'stocks')

const curves = new Map<string, PnlCurveEntry[]>()
const initialAssets = new Map<string, number>()

const csvCache = new Map<string, { date: string; close: number }[]>()

function todayStr(): string {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

function csvPath(stock: Stock): string {
  return join(STOCKS_DIR, `${stock.code}_${stock.name}.csv`)
}

function readClosePrices(stock: Stock): { date: string; close: number }[] {
  const filepath = csvPath(stock)
  const cached = csvCache.get(filepath)
  if (cached) return cached
  if (!existsSync(filepath)) {
    csvCache.set(filepath, [])
    return []
  }
  const raw = readFileSync(filepath, 'utf-8')
  const lines = raw.trim().split('\n')
  const result: { date: string; close: number }[] = []
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',')
    if (cols.length < 6) continue
    result.push({ date: cols[0].trim(), close: parseFloat(cols[2]) })
  }
  csvCache.set(filepath, result)
  return result
}

function getAllDates(stockCodes: string[]): string[] {
  let allDates: string[] = []
  for (const code of stockCodes) {
    const stock = getStockByCode(code)
    if (!stock) continue
    const prices = readClosePrices(stock)
    if (allDates.length === 0 && prices.length > 0) {
      allDates = prices.map((p) => p.date)
    }
  }
  return allDates
}

function getLastClosePrice(stockCode: string): number | null {
  const stock = getStockByCode(stockCode)
  if (!stock) return null
  const prices = readClosePrices(stock)
  if (prices.length === 0) return null
  return prices[prices.length - 1].close
}

function computeHistoricalPnl(
  stockCodes: string[],
  initialAsset: number,
  days: number
): PnlCurveEntry[] {
  const stockPrices = new Map<string, Map<string, number>>()
  let allDates: string[] = []

  for (const code of stockCodes) {
    const stock = getStockByCode(code)
    if (!stock) continue
    const prices = readClosePrices(stock)
    const map = new Map<string, number>()
    for (const p of prices) {
      map.set(p.date, p.close)
    }
    stockPrices.set(code, map)
    if (allDates.length === 0) {
      allDates = prices.map((p) => p.date)
    }
  }

  const simulationToday = allDates.length > 0 ? allDates.reduce((a, b) => a > b ? a : b) : ''
  const recentDates = allDates.filter(d => d < simulationToday).slice(-days)
  const result: PnlCurveEntry[] = []

  for (const date of recentDates) {
    let portfolioValue = 0
    let coveredCount = 0
    for (const code of stockCodes) {
      const priceMap = stockPrices.get(code)
      const close = priceMap?.get(date)
      if (close !== undefined) {
        portfolioValue += close * INITIAL_STOCK_SHARES
        coveredCount++
      }
    }
    if (coveredCount === 0) continue
    const pnl = portfolioValue - (initialAsset - INITIAL_BALANCE)
    result.push({
      date,
      value: Math.round(pnl * 100) / 100,
      pct: Math.round((pnl / initialAsset) * 10000) / 100,
    })
  }

  return result
}

function computeUserPnl(userId: string): { value: number; pct: number } {
  const user = usersStore.getById(userId)
  if (!user) return { value: 0, pct: 0 }
  const initialAsset = initialAssets.get(userId)
  if (!initialAsset) return { value: 0, pct: 0 }

  const positions = positionsStore.getByUser(userId)
  let positionValue = 0
  for (const pos of positions) {
    const lastClose = getLastClosePrice(pos.stockCode)
    const price = lastClose ?? pos.avgPrice
    positionValue += pos.quantity * price
  }

  const total = user.balance + user.frozenBalance + positionValue
  const pnl = total - initialAsset
  return {
    value: Math.round(pnl * 100) / 100,
    pct: Math.round((pnl / initialAsset) * 10000) / 100,
  }
}

let lastSettleDate = ''

export const pnlCurveStore = {
  generateForUser(userId: string, stockCodes: string[]): PnlCurveEntry[] {
    let positionCost = 0
    for (const code of stockCodes) {
      const stock = getStockByCode(code)
      if (stock) {
        positionCost += INITIAL_STOCK_SHARES * stock.initialPrice
      }
    }

    const totalInitial = INITIAL_BALANCE + positionCost
    initialAssets.set(userId, totalInitial)

    const data = computeHistoricalPnl(stockCodes, totalInitial, 30)
    curves.set(userId, data)
    console.log(
      `[pnl] 为用户 ${userId.slice(0, 8)} 生成盈亏曲线, ${data.length} 个数据点, ` +
        `持仓: ${stockCodes.join(',')}, 初始总资产: ${totalInitial.toLocaleString()}`
    )
    return data
  },

  getByUserId(userId: string): PnlCurveEntry[] {
    return curves.get(userId) ?? []
  },

  getInitialAssets(userId: string): number {
    return initialAssets.get(userId) ?? 0
  },

  appendEntry(userId: string, value: number): void {
    const data = curves.get(userId)
    if (!data) return
    const today = todayStr()
    const lastIndex = data.length - 1
    if (lastIndex >= 0 && data[lastIndex].date === today) {
      return
    }
    const initialAsset = initialAssets.get(userId) ?? 1
    data.push({
      date: today,
      value: Math.round(value * 100) / 100,
      pct: Math.round((value / initialAsset) * 10000) / 100,
    })
  },

  settleDailyForAll(): void {
    const today = todayStr()
    if (lastSettleDate === today) return
    lastSettleDate = today
    const allUsers = usersStore.getAll()
    for (const user of allUsers) {
      const data = curves.get(user.id)
      if (!data || data.length === 0) continue
      if (data[data.length - 1].date === today) continue
      const { value, pct } = computeUserPnl(user.id)
      data.push({ date: today, value, pct })
    }
  },

  loadFrom(curveMap: Record<string, PnlCurveEntry[]>, assetMap: Record<string, number>): void {
    curves.clear()
    for (const [userId, entries] of Object.entries(curveMap)) {
      if (Array.isArray(entries)) {
        curves.set(userId, entries)
      }
    }
    initialAssets.clear()
    for (const [userId, value] of Object.entries(assetMap)) {
      initialAssets.set(userId, value)
    }
  },

  getAll(): { curves: Record<string, PnlCurveEntry[]>; initialAssets: Record<string, number> } {
    return {
      curves: Object.fromEntries(curves),
      initialAssets: Object.fromEntries(initialAssets),
    }
  },

  clear(): void {
    curves.clear()
    initialAssets.clear()
  },
}
