import { useState } from 'react'
import Modal from './Modal'
import { CATEGORY_COLORS, CATEGORY_ICONS } from '../hooks/useData'
import { formatMonthDisplay } from '../utils'

const rowChevron = (
  <svg className="settings-row-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="9 18 15 12 9 6" />
  </svg>
)

export default function EditCategorySheet({
  category,
  onSave,
  onDelete,
  onClose,
  addAccount,
  deleteAccount,
  renameAccount,
  setAccountGrowth,
  month,
  exclusions = {},
  monthBalances = {},
  monthContributions = {},
  historyGrowth = {},
  setEstimateExclusion,
}) {
  const isNew = !category
  const [name, setName] = useState(category?.name ?? '')
  const [type, setType] = useState(category?.type ?? 'asset')
  const [contributing, setContributing] = useState(category?.contributing ?? false)
  // Color/icon are no longer user-editable, but kept in the data model.
  const color = category?.color ?? CATEGORY_COLORS[0]
  const icon = category?.icon ?? CATEGORY_ICONS[0]
  // New-category flow: accounts stay local until the category is created.
  const [localAccounts, setLocalAccounts] = useState([])

  // Account sub-view: null (main view), { mode: 'new' } or { mode: 'edit', id }.
  // Name and growth edits are staged here and only written back on save.
  const [accountView, setAccountView] = useState(null)
  const [accName, setAccName] = useState('')
  const [accSign, setAccSign] = useState('+')
  const [accMag, setAccMag] = useState('')
  // "Exclude this month's growth from future estimates" for the viewed month
  // only. Staged like name and growth; written back on save.
  const [accExcluded, setAccExcluded] = useState(false)

  const accounts = isNew ? localAccounts : (category?.accounts ?? [])
  const viewedAccount = accountView?.mode === 'edit'
    ? accounts.find(a => a.id === accountView.id)
    : null

  const openNewAccount = () => {
    setAccName('')
    setAccSign('+')
    setAccMag('')
    setAccountView({ mode: 'new' })
  }

  // A blank rate (null) means "use the account's history average"; 0 is a
  // typed 0%.
  const savedGrowth = (acc) => {
    if (acc?.growth == null || String(acc.growth).trim() === '') return null
    const n = Number(acc.growth)
    return Number.isFinite(n) ? n : null
  }

  const openAccount = (acc) => {
    const growth = savedGrowth(acc)
    setAccName(acc.name)
    setAccSign(growth != null && growth < 0 ? '-' : '+')
    setAccMag(growth == null ? '' : String(Math.abs(growth)))
    setAccExcluded(!!exclusions?.[month]?.[acc.id])
    setAccountView({ mode: 'edit', id: acc.id })
  }

  const stagedGrowth = () => {
    const num = parseFloat(accMag)
    return isNaN(num) ? null : num * (accSign === '-' ? -1 : 1)
  }

  const commitAccount = () => {
    const n = accName.trim()
    if (!n) return
    const growth = stagedGrowth()
    if (accountView.mode === 'new') {
      if (isNew) {
        setLocalAccounts(a => [...a, { id: `tmp_${Date.now()}`, name: n, growth }])
      } else {
        // Growth is a per-scenario forecasting lever, so it goes through
        // setAccountGrowth rather than riding along in the fact write.
        const id = addAccount(category.id, { name: n })
        if (growth != null) setAccountGrowth(category.id, id, growth)
      }
    } else if (isNew) {
      setLocalAccounts(list => list.map(a =>
        a.id === accountView.id ? { ...a, name: n, growth } : a
      ))
    } else if (viewedAccount) {
      if (n !== viewedAccount.name) renameAccount(category.id, viewedAccount.id, n)
      if (growth !== savedGrowth(viewedAccount)) setAccountGrowth(category.id, viewedAccount.id, growth)
      if (month && setEstimateExclusion && accExcluded !== !!exclusions?.[month]?.[viewedAccount.id]) {
        setEstimateExclusion(month, viewedAccount.id, accExcluded)
      }
    }
    setAccountView(null)
  }

  const deleteViewedAccount = () => {
    if (isNew) {
      setLocalAccounts(a => a.filter(x => x.id !== accountView.id))
    } else {
      if (viewedAccount && !confirm(`Delete "${viewedAccount.name}" and its balance history?`)) return
      deleteAccount(category.id, accountView.id)
    }
    setAccountView(null)
  }

  const handleSave = () => {
    if (!name.trim()) return
    onSave({ name: name.trim(), type, color, icon, contributing }, localAccounts)
  }

  return (
    <Modal
      title={
        accountView
          ? (accountView.mode === 'new' ? 'Add account' : 'Edit account')
          : (isNew ? 'New category' : 'Edit category')
      }
      onBack={accountView ? () => setAccountView(null) : undefined}
      onClose={onClose}
      footer={accountView ? (
        <div className="modal-actions">
          {accountView.mode === 'edit' && (
            <button className="btn btn-destructive" onClick={deleteViewedAccount}>
              Delete account
            </button>
          )}
          <button
            className="btn btn-primary"
            onClick={commitAccount}
            disabled={!accName.trim()}
          >
            {accountView.mode === 'new' ? 'Add account' : 'Save changes'}
          </button>
        </div>
      ) : (
        <div className="modal-actions">
          {!isNew && (
            <button
              className="btn btn-destructive"
              onClick={() => {
                if (confirm(`Delete "${category.name}" and all its accounts?`)) {
                  onDelete()
                  onClose()
                }
              }}
            >
              Delete category
            </button>
          )}
          <button
            className="btn btn-primary"
            onClick={handleSave}
            disabled={!name.trim()}
          >
            {isNew ? 'Create category' : 'Save changes'}
          </button>
        </div>
      )}
    >
      {accountView ? (
        <>
          <div className="form-group">
            <label className="form-label">Name</label>
            <input
              className="input"
              placeholder="e.g. Checking"
              value={accName}
              autoFocus={accountView.mode === 'new'}
              onChange={e => setAccName(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') commitAccount() }}
            />
          </div>
          <div className="form-group">
            <label className="form-label">Annual growth</label>
            <div className="growth-editor">
              <div className="type-toggle sign-toggle" data-pos={accSign === '-' ? 1 : 0}>
                <span className="type-toggle-thumb" aria-hidden="true" />
                <button
                  type="button"
                  className={`type-toggle-btn${accSign === '+' ? ' active' : ''}`}
                  aria-label="Positive growth"
                  onClick={() => setAccSign('+')}
                >+</button>
                <button
                  type="button"
                  className={`type-toggle-btn${accSign === '-' ? ' active' : ''}`}
                  aria-label="Negative growth"
                  onClick={() => setAccSign('-')}
                >−</button>
              </div>
              <div className="growth-rate-wrap">
                <input
                  className="input growth-rate-input"
                  inputMode="decimal"
                  placeholder="Average"
                  value={accMag}
                  onChange={e => setAccMag(e.target.value.replace(/[^0-9.]/g, ''))}
                  onKeyDown={e => { if (e.key === 'Enter') commitAccount() }}
                />
                {accMag !== '' && <span className="growth-rate-suffix" aria-hidden="true">%</span>}
              </div>
            </div>
            <p className="growth-hint">
              {(() => {
                const avg = accountView.mode === 'edit' ? historyGrowth[accountView.id] : undefined
                if (avg == null) return 'Used for future estimates. Leave blank to use average growth'
                const pct = `${avg < 0 ? '−' : ''}${Math.abs(Math.round(avg * 1000) / 10)}%`
                return stagedGrowth() == null
                  ? `Blank uses this account's average growth: ${pct}`
                  : `Used for future estimates. Leave blank to use the average: ${pct}`
              })()}
            </p>
          </div>
          {/* Only a month with an entered balance or contribution has
              anything to exclude. */}
          {accountView.mode === 'edit' && !isNew && month
            && (monthBalances[accountView.id] != null
              || monthContributions[accountView.id] != null
              || exclusions?.[month]?.[accountView.id]) && (
            <div className="form-group">
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  className="checkbox-input"
                  checked={accExcluded}
                  onChange={e => setAccExcluded(e.target.checked)}
                />
                <span className="checkbox-label">
                  Exclude {formatMonthDisplay(month).split(' ')[0]}'s growth from future estimates
                </span>
              </label>
              <p className="growth-hint">Use for one-off adjustments that don't repeat</p>
            </div>
          )}
        </>
      ) : (
        <>
          <div className="form-group">
            <label className="form-label">Name</label>
            <input
              className="input"
              placeholder="e.g. Retirement"
              value={name}
              onChange={e => setName(e.target.value)}
            />
          </div>

          <div className="form-group">
            <label className="form-label">Type</label>
            <div className="type-toggle" data-pos={type === 'liability' ? 1 : 0}>
              <span className="type-toggle-thumb" aria-hidden="true" />
              <button type="button" className={`type-toggle-btn${type === 'asset' ? ' active' : ''}`} onClick={() => setType('asset')}>Asset</button>
              <button type="button" className={`type-toggle-btn${type === 'liability' ? ' active' : ''}`} onClick={() => setType('liability')}>Liability</button>
            </div>
            <label className="checkbox-row" style={{ marginTop: 14 }}>
              <input
                type="checkbox"
                className="checkbox-input"
                checked={contributing}
                onChange={e => setContributing(e.target.checked)}
              />
              <span className="checkbox-label">Contributing monthly</span>
            </label>
          </div>

          {/* Accounts — a settings-style table of rows that each open the
              account sub-view, with "Add account" as a permanent last row. */}
          <div className="form-group">
            <label className="form-label">Accounts</label>
            <div className="settings-card">
              {accounts.map(acc => (
                <button
                  key={acc.id}
                  type="button"
                  className="settings-row"
                  onClick={() => openAccount(acc)}
                >
                  <span className="settings-row-lead">{acc.name}</span>
                  <span className="settings-row-trail">
                    {savedGrowth(acc) != null && savedGrowth(acc) !== 0 && (
                      <span className="settings-row-value">
                        {savedGrowth(acc) < 0 ? `−${Math.abs(savedGrowth(acc))}%` : `${savedGrowth(acc)}%`}
                      </span>
                    )}
                    {rowChevron}
                  </span>
                </button>
              ))}
              <button type="button" className="settings-row" onClick={openNewAccount}>
                <span className="settings-row-lead">
                  <svg className="settings-row-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <line x1="12" y1="5" x2="12" y2="19" />
                    <line x1="5" y1="12" x2="19" y2="12" />
                  </svg>
                  Add account
                </span>
              </button>
            </div>
          </div>
        </>
      )}
    </Modal>
  )
}
