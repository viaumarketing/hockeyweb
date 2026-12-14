// The league's officiating fees (inside an <ActionForm>): one row per role, one column per game type,
// and the currency. An empty playoff or exhibition fee is the regular season's.
import { CURRENCIES } from '@/lib/money';
import { roleName } from '@/lib/office/crews';
import { amountCell, GAME_TYPE_LABEL, GAME_TYPES, type Officiating } from '@/lib/people/official-pay';
import { SelectField, TextField } from './fields';

export function OfficialFeeFields({ roles, value }: { roles: string[]; value: Officiating }) {
  return (
    <div className="space-y-4">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[30rem] text-sm">
          <thead>
            <tr className="text-left text-xs font-semibold text-slate-500">
              <th scope="col" className="pb-2 pr-3">Role</th>
              {GAME_TYPES.map(t => <th key={t} scope="col" className="pb-2 pr-3">{GAME_TYPE_LABEL[t]}</th>)}
            </tr>
          </thead>
          <tbody>
            {roles.map(role => {
              const f = value.fees[role];
              const regular = f?.regular;
              return (
                <tr key={role} className="align-top">
                  <th scope="row" className="py-1.5 pr-3 text-left font-medium text-slate-800">{roleName(role)}</th>
                  {GAME_TYPES.map(t => (
                    <td key={t} className="py-1.5 pr-3">
                      <TextField
                        name={`fee_${role}_${t}`}
                        aria-label={`${roleName(role)}, ${GAME_TYPE_LABEL[t].toLowerCase()}`}
                        defaultValue={f?.[t] != null ? amountCell(f[t]!) : ''}
                        placeholder={t === 'regular' ? '0.00' : regular != null ? amountCell(regular) : 'Same'}
                        inputMode="decimal"
                        maxLength={10}
                        autoComplete="off"
                        className="min-w-24"
                      />
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <SelectField name="currency" label="Currency" defaultValue={value.currency} className="max-w-48">
        {CURRENCIES.map(c => <option key={c} value={c}>{c.toUpperCase()}</option>)}
      </SelectField>
    </div>
  );
}
