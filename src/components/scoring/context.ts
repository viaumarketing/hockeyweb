'use client';
// What every part of the console reads: the sheet as shown, names, teams, and how to send a command.
import { createContext, useContext } from 'react';
import type { Command } from '@/lib/scoring/commands';
import type { Names, TimeMode } from '@/lib/scoring/format';
import type { ConsoleState, ConsoleTeam, Sheet, SheetRules } from '@/lib/scoring/types';
import type { GridPlayer } from './parts';
import type { ConsoleStore, Snapshot } from './useConsole';

export interface RunOptions {
  /** show an undo button in the confirmation */
  undo?: boolean;
  /** no confirmation message (errors are always shown) */
  quiet?: boolean;
}

export interface ConsoleApi {
  snap: Snapshot;
  store: ConsoleStore;
  base: ConsoleState;
  /** the sheet as shown: the server's, with the commands still on their way */
  sheet: Sheet;
  rules: SheetRules;
  names: Names;
  team: (id: number) => ConsoleTeam;
  /** a team's colour, readable on the console's dark background */
  color: (id: number) => string;
  other: (id: number) => number;
  timeMode: TimeMode;
  setTimeMode: (m: TimeMode) => void;
  /** send a command; false (and a message) when it is refused here */
  run: (cmd: Command, label: string, opts?: RunOptions) => boolean;
  /** a team's dressed players, by number (goalies last) */
  dressed: (teamId: number, opts?: { goaliesOnly?: boolean; skatersOnly?: boolean }) => GridPlayer[];
  /** seconds into the current period by the console's clock (null on the arena clock) */
  elapsedNow: () => number | null;
  readOnly: boolean;
  /** this device asks for the shooter on each shot (and counts a goal as the scorer's shot) */
  shooters: boolean;
}

export const ConsoleContext = createContext<ConsoleApi | null>(null);

export function useConsoleApi(): ConsoleApi {
  const c = useContext(ConsoleContext);
  if (!c) throw new Error('useConsoleApi outside the console');
  return c;
}
