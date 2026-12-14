'use client';
// The site's language for client components: the league layout wraps its pages in LocaleProvider.
import { createContext, useContext } from 'react';
import { translator, type Locale, type Translator } from './index';

const LocaleContext = createContext<Locale>('en');

export function LocaleProvider({ locale, children }: { locale: Locale; children: React.ReactNode }) {
  return <LocaleContext.Provider value={locale}>{children}</LocaleContext.Provider>;
}

export const useLocale = (): Locale => useContext(LocaleContext);
export const useT = (): Translator => translator(useContext(LocaleContext));
