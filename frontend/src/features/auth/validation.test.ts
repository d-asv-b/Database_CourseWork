import { describe, expect, it } from 'vitest'
import { loginSchema, registrationSchema } from './schemas'
import {
    adminSections,
    availableAdminSections,
    canAccessAdmin,
    hasPermission,
    Permission,
} from './permissions'

const password = '🔒'.repeat(15)
const data = { name: '  Анна  ', email: 'user@example.org', password, confirmation: password }

describe('registration', () => {
    it('trims ASCII whitespace and preserves the password', () => {
        const secret = '  ' + password + '  '
        const result = registrationSchema.parse({
            ...data,
            email: ' U+tag@Example.org ',
            password: secret,
            confirmation: secret,
        })

        expect(result).toEqual({ name: 'Анна', email: 'u+tag@example.org', password: secret })
    })

    it.each(['', ' \t ', 'a\u0085b', 'a\u007fb', '😃'.repeat(129)])(
        'rejects invalid name %#',
        (name) => {
            expect(registrationSchema.safeParse({ ...data, name }).success).toBe(false)
        },
    )

    it.each([14, 15, 128, 129])('counts Unicode code points: %i', (length) => {
        const secret = '🔒'.repeat(length)
        const result = registrationSchema.safeParse({
            ...data,
            password: secret,
            confirmation: secret,
        })

        expect(result.success).toBe(length === 15 || length === 128)
    })

    it('requires matching passwords', () => {
        expect(registrationSchema.safeParse({ ...data, confirmation: 'other' }).success).toBe(false)
    })
})

describe('login', () => {
    it.each([
        'a+b@example.org',
        '"a @ b"@example.org',
        'user@xn--d1acufc.xn--p1ai',
        '"a\\"b"@example.com',
    ])('accepts %s', (email) => {
        expect(loginSchema.safeParse({ email, password: 'x' }).success).toBe(true)
    })

    it.each([
        '.a@example.org',
        'a..b@example.org',
        'a@local',
        'б@example.org',
        'a@-bad.org',
        'a@bad-.org',
        'a'.repeat(65) + '@example.org',
        'a@' + 'a'.repeat(64) + '.org',
    ])('rejects %s', (email) => {
        expect(loginSchema.safeParse({ email, password }).success).toBe(false)
    })

    it('uses the login byte limit, not the registration minimum', () => {
        const email = data.email

        expect(loginSchema.safeParse({ email, password: '' }).success).toBe(false)
        expect(loginSchema.safeParse({ email, password: '🔒'.repeat(128) }).success).toBe(true)
        expect(loginSchema.safeParse({ email, password: '🔒'.repeat(129) }).success).toBe(false)
    })
})

describe('permissions', () => {
    const profile = (permissions: number, roles: string[] = ['TRADER']) => ({ permissions, roles })
    const paths = (user: ReturnType<typeof profile>) =>
        availableAdminSections(user).map((section) => section.path)

    it('requires all bits of a combined mask', () => {
        const mask = Permission.ManageAssets | Permission.ManageMarkets

        expect(hasPermission(1, mask)).toBe(false)
        expect(hasPermission(3, mask)).toBe(true)
    })

    it.each([1, 2, 4, 8, 15])('allows known administrative rights: %i', (mask) => {
        expect(canAccessAdmin(profile(mask))).toBe(true)
    })

    it('allows ADMIN without permission bits', () => {
        expect(canAccessAdmin(profile(0, ['ADMIN']))).toBe(true)
    })

    it('does not grant access to guests or unknown bits', () => {
        expect(canAccessAdmin(profile(0))).toBe(false)
        expect(canAccessAdmin(profile(16))).toBe(false)
        expect(canAccessAdmin(profile(0, []))).toBe(false)
    })

    it('lists admin sections in menu order', () => {
        expect(adminSections.map(({ path, label }) => [path, label])).toEqual([
            ['assets', 'Активы'],
            ['markets', 'Рынки'],
            ['simulation', 'Симуляция'],
            ['analytics', 'Аналитика'],
            ['accounts', 'Счета пользователей'],
        ])
    })

    it.each([
        ['assets', Permission.ManageAssets],
        ['markets', Permission.ManageMarkets],
        ['simulation', Permission.ManageSimulation],
        ['accounts', Permission.ReadAnyAccount],
    ])('opens the %s section by its own bit', (path, bit) => {
        expect(paths(profile(bit))).toEqual([path])
    })

    it('opens analytics only for ADMIN regardless of mask', () => {
        expect(paths(profile(15))).toEqual(['assets', 'markets', 'simulation', 'accounts'])
        expect(paths(profile(0, ['ADMIN']))).toEqual(['analytics'])
        expect(paths(profile(0, ['admin']))).toEqual([])
        expect(paths(profile(15, ['ADMIN', 'TRADER']))).toEqual([
            'assets',
            'markets',
            'simulation',
            'analytics',
            'accounts',
        ])
    })

    it('treats mask 15 without the ADMIN role as admin access without analytics', () => {
        const user = profile(15, ['TRADER'])

        expect(canAccessAdmin(user)).toBe(true)
        expect(paths(user)).not.toContain('analytics')
    })
})
