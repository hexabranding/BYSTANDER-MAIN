import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ArrowRight, Eye, EyeOff, Siren } from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/context/AuthContext'
import { useDocumentTitle } from '@/hooks/useUi'
import { CITIES } from '@/utils/constants'
import { cn } from '@/utils/cn'
import { Button } from '@/components/common/Button'
import { Card, CardBody } from '@/components/common/Card'
import { FormField, Input, Select } from '@/components/forms/FormField'
import { registerAmbulance } from '@/services/ambulanceService'
import apiClient from '@/services/apiClient'

const AMBULANCE_TYPES = [
  'Basic Life Support (BLS)',
  'Advanced Life Support (ALS)',
  'ICU on Wheels',
  'Patient Transport',
]

const EQUIPMENT_OPTIONS = [
  { key: 'oxygenFitted', label: 'Oxygen Cylinder' },
  { key: 'ventilatorFitted', label: 'Ventilator / ICU' },
  { key: 'stretcherAvailable', label: 'Stretcher Bed' },
]

export function RegisterAmbulancePage() {
  useDocumentTitle('Register as Ambulance Driver · Bystander')
  const navigate = useNavigate()
  const { login } = useAuth()

  const [form, setForm] = useState({
    fullName: '',
    phone: '',
    email: '',
    password: '',
    confirmPassword: '',
    vehicleNumber: '',
    ambulanceType: AMBULANCE_TYPES[0],
    city: CITIES[0] || 'Kochi, KL',
    area: '',
    baseHospital: '',
    oxygenFitted: true,
    ventilatorFitted: false,
    stretcherAvailable: true,
  })

  const [showPassword, setShowPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const [loading, setLoading] = useState(false)

  const handleSubmit = async (e) => {
    e.preventDefault()

    if (!form.fullName.trim() || !form.phone.trim() || !form.vehicleNumber.trim() || !form.password) {
      toast.error('Please fill in all mandatory fields.')
      return
    }

    if (form.password.length < 6) {
      toast.error('Password must be at least 6 characters.')
      return
    }

    if (form.password !== form.confirmPassword) {
      toast.error('Passwords do not match.')
      return
    }

    setLoading(true)
    try {
      const res = await registerAmbulance(form)
      const token = res?.token || res?.data?.token
      if (token) {
        apiClient.setAuthToken(token)
      }

      // Automatically authenticate the driver session into AuthContext
      let loggedIn = false
      try {
        const loginRes = await login({
          identifier: form.phone.trim() || form.email.trim(),
          password: form.password,
          role: 'ambulance',
        })
        loggedIn = Boolean(loginRes?.ok)
      } catch (authErr) {
        console.warn('Auto-login notice:', authErr)
      }

      toast.success('Registration submitted!', {
        description: 'Welcome to Bystander Emergency Network. Your application has been submitted for admin verification.',
      })

      if (loggedIn) {
        navigate('/ambulance/dashboard', { replace: true })
      } else {
        window.location.href = '/ambulance/dashboard'
      }
    } catch (err) {
      toast.error('Registration failed', {
        description: err.response?.data?.message || err.message || 'Unable to register ambulance.',
      })
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-start gap-3.5">
        <span
          className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-gradient-to-br from-red-600 to-red-700 text-white shadow-[0_14px_28px_-14px_rgba(220,38,38,0.8)]"
          aria-hidden="true"
        >
          <Siren className="h-6 w-6" />
        </span>
        <div className="min-w-0">
          <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-red-700">
            Emergency Network · Ambulance Onboarding
          </p>
          <h1 className="mt-0.5 font-display text-2xl font-extrabold text-ink">
            Register Ambulance & Driver
          </h1>
          <p className="mt-1 text-sm text-muted">
            Connect your ambulance to families and hospital caretakers across your city for urgent patient transport.
          </p>
        </div>
      </div>

      <Card>
        <CardBody>
          <form onSubmit={handleSubmit} className="space-y-6">
            {/* Driver Details */}
            <div className="space-y-4">
              <p className="text-[11px] font-bold uppercase tracking-wider text-faint">Driver details</p>

              <div className="grid gap-4 sm:grid-cols-2">
                <FormField label="Driver full name" htmlFor="amb-fullName" required>
                  <Input
                    id="amb-fullName"
                    placeholder="e.g. Rajesh Patil"
                    value={form.fullName}
                    onChange={(e) => setForm({ ...form, fullName: e.target.value })}
                  />
                </FormField>

                <FormField label="Emergency phone" htmlFor="amb-phone" required>
                  <Input
                    id="amb-phone"
                    type="tel"
                    placeholder="e.g. +91 98201 12233"
                    value={form.phone}
                    onChange={(e) => setForm({ ...form, phone: e.target.value })}
                  />
                </FormField>
              </div>

              <FormField label="Email address (optional)" htmlFor="amb-email">
                <Input
                  id="amb-email"
                  type="email"
                  placeholder="e.g. rajesh@ambulance.org"
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                />
              </FormField>
            </div>

            {/* Vehicle & Service Area */}
            <div className="space-y-4 border-t border-line pt-5">
              <p className="text-[11px] font-bold uppercase tracking-wider text-faint">Vehicle & service area</p>

              <div className="grid gap-4 sm:grid-cols-2">
                <FormField label="Vehicle plate number" htmlFor="amb-vehicle" required>
                  <Input
                    id="amb-vehicle"
                    placeholder="e.g. KL 11 AZ 4421"
                    value={form.vehicleNumber}
                    onChange={(e) => setForm({ ...form, vehicleNumber: e.target.value.toUpperCase() })}
                  />
                </FormField>

                <FormField label="Operational city" htmlFor="amb-city" required>
                  <Select
                    id="amb-city"
                    value={form.city}
                    onChange={(e) => setForm({ ...form, city: e.target.value })}
                  >
                    {CITIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </Select>
                </FormField>
              </div>

              <FormField label="Ambulance category" htmlFor="amb-type" required>
                <Select
                  id="amb-type"
                  value={form.ambulanceType}
                  onChange={(e) => setForm({ ...form, ambulanceType: e.target.value })}
                >
                  {AMBULANCE_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </Select>
              </FormField>

              <div className="grid gap-4 sm:grid-cols-2">
                <FormField label="Locality / Area" htmlFor="amb-area">
                  <Input
                    id="amb-area"
                    placeholder="e.g. Palarivattom, Edappally"
                    value={form.area}
                    onChange={(e) => setForm({ ...form, area: e.target.value })}
                  />
                </FormField>

                <FormField label="Base hospital" htmlFor="amb-hospital">
                  <Input
                    id="amb-hospital"
                    placeholder="e.g. Aster Medcity, MIMS"
                    value={form.baseHospital}
                    onChange={(e) => setForm({ ...form, baseHospital: e.target.value })}
                  />
                </FormField>
              </div>
            </div>

            {/* Installed Medical Equipment */}
            <div className="space-y-2.5 border-t border-line pt-5">
              <p className="text-[11px] font-bold uppercase tracking-wider text-faint">
                Installed medical equipment
              </p>
              <div className="grid gap-2.5 sm:grid-cols-3">
                {EQUIPMENT_OPTIONS.map((item) => {
                  const checked = Boolean(form[item.key])
                  return (
                    <label
                      key={item.key}
                      className={cn(
                        'flex cursor-pointer items-center gap-2.5 rounded-xl border px-3.5 py-3 text-xs font-semibold transition',
                        checked
                          ? 'border-red-300 bg-red-50/60 text-ink shadow-2xs'
                          : 'border-line bg-white text-muted hover:border-line-strong hover:bg-slate-50',
                      )}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => setForm({ ...form, [item.key]: e.target.checked })}
                        className="h-4 w-4 shrink-0 rounded border-line-strong text-red-600 focus:ring-red-500"
                      />
                      <span className="leading-snug">{item.label}</span>
                    </label>
                  )
                })}
              </div>
            </div>

            {/* Account Password */}
            <div className="space-y-4 border-t border-line pt-5">
              <p className="text-[11px] font-bold uppercase tracking-wider text-faint">Account security</p>

              <div className="grid gap-4 sm:grid-cols-2">
                <FormField label="Password" htmlFor="amb-password" required>
                  <div className="relative">
                    <Input
                      id="amb-password"
                      type={showPassword ? 'text' : 'password'}
                      placeholder="At least 6 characters"
                      className="pr-10"
                      value={form.password}
                      onChange={(e) => setForm({ ...form, password: e.target.value })}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-faint hover:text-ink"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </FormField>

                <FormField label="Confirm password" htmlFor="amb-confirmPassword" required>
                  <div className="relative">
                    <Input
                      id="amb-confirmPassword"
                      type={showConfirmPassword ? 'text' : 'password'}
                      placeholder="Re-enter password"
                      className="pr-10"
                      value={form.confirmPassword}
                      onChange={(e) => setForm({ ...form, confirmPassword: e.target.value })}
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPassword((v) => !v)}
                      aria-label={showConfirmPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md p-1 text-faint hover:text-ink"
                    >
                      {showConfirmPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </FormField>
              </div>
            </div>

            <Button
              type="submit"
              size="lg"
              className="w-full bg-red-600 text-white hover:bg-red-700"
              loading={loading}
              iconRight={ArrowRight}
            >
              Register Ambulance
            </Button>

            <p className="text-center text-xs text-muted">
              Already registered as an ambulance driver?{' '}
              <Link to="/login" className="font-bold text-red-700 hover:underline">
                Log in here
              </Link>
            </p>
          </form>
        </CardBody>
      </Card>
    </div>
  )
}

export default RegisterAmbulancePage
