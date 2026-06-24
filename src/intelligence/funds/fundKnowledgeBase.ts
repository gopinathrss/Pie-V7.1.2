/** Static fund profiles — merged when live sources lack allocation detail. */
export type FundKnowledgeProfile = {
  assetClass?: string
  geographyPrimary?: string
  geographyBreakdown?: Record<string, number>
  sectorBreakdown?: Record<string, number>
  currencyExposure?: string
  topHoldings?: Array<{ name: string; weight: number }>
  concentrationRisk?: 'LOW' | 'MEDIUM' | 'HIGH'
  beta?: number
}

export const KNOWN_FUNDS: Record<string, FundKnowledgeProfile> = {
  IE00B3XXRP09: {
    assetClass: 'EQUITY',
    geographyPrimary: 'US',
    geographyBreakdown: { US: 100 },
    sectorBreakdown: {
      Technology: 32,
      Healthcare: 13,
      Financials: 13,
      ConsumerDiscretionary: 11,
      Industrials: 9,
      Other: 22
    },
    currencyExposure: 'USD',
    topHoldings: [
      { name: 'Apple', weight: 7.1 },
      { name: 'Microsoft', weight: 6.8 },
      { name: 'Nvidia', weight: 6.2 },
      { name: 'Amazon', weight: 3.8 },
      { name: 'Meta', weight: 2.5 }
    ],
    concentrationRisk: 'MEDIUM',
    beta: 1.0
  },
  IE00B4L5Y983: {
    assetClass: 'EQUITY',
    geographyPrimary: 'GLOBAL',
    geographyBreakdown: { US: 62, Europe: 18, Emerging: 12, Other: 8 },
    sectorBreakdown: {
      Technology: 24,
      Financials: 16,
      Healthcare: 12,
      Industrials: 11,
      ConsumerDiscretionary: 10,
      Other: 27
    },
    currencyExposure: 'MIXED',
    concentrationRisk: 'LOW',
    beta: 1.0
  },
  IE00BKM4GZ66: {
    assetClass: 'EQUITY',
    geographyPrimary: 'GLOBAL',
    geographyBreakdown: { Emerging: 85, Other: 15 },
    sectorBreakdown: {
      Technology: 22,
      Financials: 20,
      ConsumerDiscretionary: 14,
      Other: 44
    },
    currencyExposure: 'MIXED',
    concentrationRisk: 'MEDIUM',
    beta: 1.15
  },
  IE00BK5BQT80: {
    assetClass: 'EQUITY',
    geographyPrimary: 'GLOBAL',
    geographyBreakdown: { US: 58, Europe: 20, Emerging: 14, Other: 8 },
    currencyExposure: 'MIXED',
    concentrationRisk: 'LOW',
    beta: 1.0
  },
  IE00B52VJ196: {
    assetClass: 'EQUITY',
    geographyPrimary: 'EUROPE',
    geographyBreakdown: { Europe: 100 },
    sectorBreakdown: {
      Financials: 18,
      Industrials: 16,
      Healthcare: 14,
      Technology: 10,
      Other: 42
    },
    currencyExposure: 'EUR',
    concentrationRisk: 'LOW',
    beta: 0.95
  },
  IE00B3F81H35: {
    assetClass: 'BONDS',
    geographyPrimary: 'EUROPE',
    geographyBreakdown: { Europe: 95, Other: 5 },
    currencyExposure: 'EUR',
    concentrationRisk: 'LOW',
    beta: 0.35
  },
  CZ0008476009: {
    assetClass: 'BONDS',
    geographyPrimary: 'CZECH',
    geographyBreakdown: { Czech: 85, Europe: 15 },
    sectorBreakdown: { Government: 45, Corporate: 40, Other: 15 },
    currencyExposure: 'CZK',
    concentrationRisk: 'LOW',
    beta: 0.25
  },
  CZ0008472264: {
    assetClass: 'CASH',
    geographyPrimary: 'CZECH',
    geographyBreakdown: { Czech: 100 },
    currencyExposure: 'CZK',
    concentrationRisk: 'LOW',
    beta: 0.05
  },
  CZ0008476041: {
    assetClass: 'MIXED',
    geographyPrimary: 'GLOBAL',
    geographyBreakdown: { US: 35, Europe: 30, Czech: 20, Other: 15 },
    currencyExposure: 'MIXED',
    concentrationRisk: 'MEDIUM',
    beta: 0.75
  },
  CZ0008476058: {
    assetClass: 'BONDS',
    geographyPrimary: 'CZECH',
    geographyBreakdown: { Czech: 70, Europe: 30 },
    sectorBreakdown: { Corporate: 55, Financials: 25, Other: 20 },
    currencyExposure: 'CZK',
    concentrationRisk: 'MEDIUM',
    beta: 0.4
  },
  CZ0008472271: {
    assetClass: 'EQUITY',
    geographyPrimary: 'GLOBAL',
    geographyBreakdown: { US: 55, Europe: 25, Emerging: 12, Other: 8 },
    sectorBreakdown: {
      Technology: 28,
      Healthcare: 12,
      Financials: 11,
      ConsumerDiscretionary: 10,
      Other: 39
    },
    currencyExposure: 'MIXED',
    topHoldings: [
      { name: 'Apple', weight: 5.2 },
      { name: 'Microsoft', weight: 4.8 },
      { name: 'Nvidia', weight: 4.1 }
    ],
    concentrationRisk: 'MEDIUM',
    beta: 1.05
  },
  CZ0008472289: {
    assetClass: 'EQUITY',
    geographyPrimary: 'GLOBAL',
    geographyBreakdown: { US: 60, Europe: 22, Emerging: 10, Other: 8 },
    sectorBreakdown: {
      Technology: 30,
      Healthcare: 12,
      Financials: 11,
      Other: 47
    },
    currencyExposure: 'MIXED',
    concentrationRisk: 'MEDIUM',
    beta: 1.08
  }
}

/** Erste Investiční centrum URL slug hints per ISIN. */
export const ERSTE_FUND_SLUGS: Record<string, string> = {
  CZ0008476009: 'sporobond',
  CZ0008472264: 'sporoinvest',
  CZ0008476041: 'dynamic-mix',
  CZ0008476058: 'corporate-bonds-cs',
  CZ0008472271: 'top-stocks',
  CZ0008472289: 'top-stocks'
}
