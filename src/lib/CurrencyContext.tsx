import React, { createContext, useContext, useState, useEffect, ReactNode } from 'react';

export const SUPPORTED_CURRENCIES = [
  { code: 'USD', symbol: '$', name: 'US Dollar' },
  { code: 'EUR', symbol: '€', name: 'Euro' },
  { code: 'GBP', symbol: '£', name: 'British Pound' },
  { code: 'AUD', symbol: 'A$', name: 'Australian Dollar' },
  { code: 'CAD', symbol: 'C$', name: 'Canadian Dollar' },
  { code: 'JPY', symbol: '¥', name: 'Japanese Yen' },
  { code: 'CNY', symbol: '¥', name: 'Chinese Yuan' },
  { code: 'SGD', symbol: 'S$', name: 'Singapore Dollar' },
  { code: 'IDR', symbol: 'Rp', name: 'Indonesian Rupiah' },
  { code: 'CHF', symbol: 'Fr', name: 'Swiss Franc' },
];

interface CurrencyContextType {
  selectedCurrency: string;
  setCurrency: (code: string) => void;
  rates: Record<string, number>;
  convert: (amount: number, from?: string) => number;
  formatPrice: (amount: number, from?: string) => string;
  isLoading: boolean;
}

const CurrencyContext = createContext<CurrencyContextType | undefined>(undefined);

export function CurrencyProvider({ children }: { children: ReactNode }) {
  const [selectedCurrency] = useState('IDR');
  const [rates] = useState<Record<string, number>>({ IDR: 1 });
  const isLoading = false;

  const setCurrency = (_code: string) => {
    try {
      localStorage.setItem('site_default_currency', 'IDR');
      localStorage.setItem('preferred_currency', 'IDR');
    } catch {
      // ignore storage errors
    }
  };

  const convert = (amount: number, _from?: string) => {
    return Math.round(Number(amount || 0));
  };

  const formatPrice = (amount: number, _from?: string) => {
    const safe = Math.round(Number(amount || 0));
    return `Rp ${safe.toLocaleString('id-ID', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    })}`;
  };

  return (
    <CurrencyContext.Provider value={{ selectedCurrency, setCurrency, rates, convert, formatPrice, isLoading }}>
      {children}
    </CurrencyContext.Provider>
  );
}

export function useCurrency() {
  const context = useContext(CurrencyContext);
  if (context === undefined) {
    throw new Error('useCurrency must be used within a CurrencyProvider');
  }
  return context;
}
