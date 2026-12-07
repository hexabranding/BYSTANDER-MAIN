import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { motion } from 'framer-motion'
import { toast } from 'sonner'
import { Pencil, RefreshCw, ShieldCheck, Timer } from 'lucide-react'
import { useDocumentTitle } from '@/hooks/useUi'
import { useAuth } from '@/context/AuthContext'
import { authService } from '@/services'
import { FormField, Input } from '@/components/forms/FormField'
import { Button } from '@/components/common/Button'

const OTP_LENGTH = 6
const RESEND_SECONDS = 30

const ROLE_HOME = {
  customer: '/customer/dashboard',
  caregiver: '/caregiver/dashboard',
  admin: '/admin/dashboard',
}

const formatTime = (total) => `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`

export function VerifyOtpPage() {
  useDocumentTitle('Verify OTP')
  const navigate = useNavigate()
  const location = useLocation()
  const { user, isLoggedIn, guestLogin } = useAuth()

  const state = location.state || {}
  const email = (state.email || user?.email || '').trim()
  const defaultRole = user?.role
  const next = state.next || ROLE_HOME[defaultRole] || '/customer/dashboard'

  const [digits, setDigits] = useState(() => Array(OTP_LENGTH).fill(''))
  const [error, setError] = useState('')
  const [verifying, setVerifying] = useState(false)
  const [resending, setResending] = useState(false)
  const [shakeKey, setShakeKey] = useState(0)
  const [secondsLeft, setSecondsLeft] = useState(RESEND_SECONDS)
  const inputsRef = useRef([])

  const code = digits.join('')
  const complete = code.length === OTP_LENGTH

  useEffect(() => {
    if (secondsLeft <= 0) return undefined
    const timer = setTimeout(() => setSecondsLeft((value) => value - 1), 1000)
    return () => clearTimeout(timer)
  }, [secondsLeft])

  const focusAt = (index) => {
    const target = inputsRef.current[Math.max(0, Math.min(OTP_LENGTH - 1, index))]
    target?.focus()
    target?.select?.()
  }

  const spreadCode = (raw, startAt = 0) => {
    const cleaned = raw.replace(/\D/g, '')
    if (!cleaned) return
    setError('')
    setDigits((prev) => {
      const nextDigits = [...prev]
      for (let i = 0; i < cleaned.length && startAt + i < OTP_LENGTH; i += 1) {
        nextDigits[startAt + i] = cleaned[i]
      }
      return nextDigits
    })
    const landed = Math.min(OTP_LENGTH - 1, startAt + cleaned.length)
    setTimeout(() => focusAt(landed), 0)
  }

  const handleChange = (index, value) => {
    const cleaned = value.replace(/\D/g, '')
    if (cleaned.length > 1) {
      spreadCode(cleaned, index)
      return
    }
    setError('')
    setDigits((prev) => {
      const nextDigits = [...prev]
      nextDigits[index] = cleaned
      return nextDigits
    })
    if (cleaned && index < OTP_LENGTH - 1) focusAt(index + 1)
  }

  const handleKeyDown = (index, event) => {
    if (event.key === 'Backspace' && !digits[index] && index > 0) {
      event.preventDefault()
      setDigits((prev) => {
        const nextDigits = [...prev]
        nextDigits[index - 1] = ''
        return nextDigits
      })
      focusAt(index - 1)
    } else if (event.key === 'ArrowLeft' && index > 0) {
      event.preventDefault()
      focusAt(index - 1)
    } else if (event.key === 'ArrowRight' && index < OTP_LENGTH - 1) {
      event.preventDefault()
      focusAt(index + 1)
    }
  }

  const handlePaste = (event) => {
    const pasted = (event.clipboardData?.getData('text') || '').replace(/\D/g, '')
    if (!pasted) return
    event.preventDefault()
    spreadCode(pasted, 0)
  }

  const handleSubmitCode = async (event) => {
    event.preventDefault()
    if (!complete) {
      setError(`Enter all ${OTP_LENGTH} digits of the OTP`)
      setShakeKey((key) => key + 1)
      toast.error('Enter the complete 6-digit OTP')
      return
    }

    if (!email || !email.includes('@')) {
      setError('Email address is missing. Return to sign in or register to request a code.')
      setShakeKey((key) => key + 1)
      toast.error('Please request a verification code from sign in or registration.')
      return
    }

    setVerifying(true)
    try {
      if (isLoggedIn && typeof authService.validateGuestOtp === 'function') {
        const val = await authService.validateGuestOtp(email, code)
        if (!val?.ok) {
          throw new Error(val?.message || 'Incorrect verification code')
        }
        toast.success('Identity verified')
        navigate(next, { replace: true })
        return
      }

      const result = await guestLogin({
        email,
        otp: code,
        password: state.password,
        mode: state.mode || 'login',
      })
      if (!result?.ok) {
        setError(result?.message || 'Incorrect or expired verification code')
        setShakeKey((key) => key + 1)
        toast.error(result?.message || 'Verification failed')
        return
      }
      toast.success('OTP verified — you are signed in')
      navigate(state.next || ROLE_HOME[result.user?.role] || '/customer/dashboard', { replace: true })
    } catch (err) {
      setError(err?.message || 'Verification failed')
      setShakeKey((key) => key + 1)
      toast.error(err?.message || 'Verification failed')
    } finally {
      setVerifying(false)
    }
  }

  const handleResend = async () => {
    if (!email || !email.includes('@')) {
      toast.error('Please return to login or registration to request a code.')
      return
    }
    setResending(true)
    try {
      const res = await authService.requestGuestOtp(email, state.mode || 'login')
      if (!res?.ok) {
        toast.error(res?.message || 'Could not resend OTP')
        return
      }
      setSecondsLeft(RESEND_SECONDS)
      setDigits(Array(OTP_LENGTH).fill(''))
      setError('')
      focusAt(0)
      toast.success(res.message || `A new OTP was sent to ${email}`)
    } finally {
      setResending(false)
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <p className="text-[11px] font-bold uppercase tracking-wide text-primary-700">Verification</p>
        <h1 className="mt-1 font-display text-2xl font-extrabold text-ink">Verify your identity</h1>
        <p className="mt-1.5 text-sm text-muted">
          Enter the 6-digit code sent to{' '}
          <span className="font-semibold text-ink">{email || 'your registered email'}</span>. It expires in 10 minutes.
        </p>
      </div>

      <form onSubmit={handleSubmitCode} noValidate className="space-y-5">
        <FormField
          label="Verification code"
          htmlFor="otp-0"
          required
          error={error}
          hint="Type the code, or paste all six digits at once"
        >
          <motion.div
            key={shakeKey}
            initial={{ x: 0 }}
            animate={shakeKey > 0 ? { x: [0, -8, 8, -6, 6, 0] } : { x: 0 }}
            transition={{ duration: 0.4 }}
            role="group"
            aria-label={`${OTP_LENGTH} digit verification code`}
            className="flex justify-between gap-2"
          >
            {digits.map((digit, index) => (
              <Input
                key={index}
                ref={(element) => {
                  inputsRef.current[index] = element
                }}
                id={`otp-${index}`}
                value={digit}
                inputMode="numeric"
                autoComplete={index === 0 ? 'one-time-code' : 'off'}
                maxLength={1}
                disabled={verifying}
                aria-label={`Digit ${index + 1} of ${OTP_LENGTH}`}
                error={error}
                className="h-12 w-full px-0 text-center text-lg font-bold sm:w-12"
                onChange={(event) => handleChange(index, event.target.value)}
                onKeyDown={(event) => handleKeyDown(index, event)}
                onPaste={handlePaste}
              />
            ))}
          </motion.div>
        </FormField>

        <Button
          type="submit"
          size="lg"
          className="w-full"
          loading={verifying}
          disabled={!complete}
          iconRight={ShieldCheck}
        >
          Verify &amp; continue
        </Button>

        <div className="flex flex-col items-center gap-3 border-t border-line pt-4 sm:flex-row sm:justify-between">
          <Button
            variant="outline"
            size="sm"
            icon={secondsLeft > 0 ? Timer : RefreshCw}
            disabled={secondsLeft > 0 || resending}
            loading={resending}
            onClick={handleResend}
          >
            {secondsLeft > 0 ? `Resend in ${formatTime(secondsLeft)}` : 'Resend OTP'}
          </Button>
          <Button variant="ghost" size="sm" to="/login" icon={Pencil}>
            Use another email
          </Button>
        </div>
      </form>
    </div>
  )
}

export default VerifyOtpPage
