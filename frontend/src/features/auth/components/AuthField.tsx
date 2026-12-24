import { useId, useState, type ComponentProps } from 'react'
import { Eye, EyeOff } from 'lucide-react'
import { Input } from '@/shared/ui/input'
import { Button } from '@/shared/ui/button'

interface FieldProps extends ComponentProps<typeof Input> {
    label: string
    error?: string
    hint?: string
}

export function AuthField({ label, error, hint, type = 'text', ...props }: FieldProps) {
    const id = useId()
    const [visible, setVisible] = useState(false)
    const password = type === 'password'
    const Icon = visible ? EyeOff : Eye
    const target = props.name === 'confirmation' ? 'повтор пароля' : 'пароль'
    const action = visible ? 'Скрыть' : 'Показать'
    const note = error || hint

    return (
        <div className="grid gap-1.5">
            <label className="text-sm font-medium" htmlFor={id}>
                {label}
            </label>
            <div className="relative">
                <Input
                    {...props}
                    id={id}
                    type={password && visible ? 'text' : type}
                    className={password ? 'pr-11' : undefined}
                    aria-invalid={!!error}
                    aria-describedby={note ? `${id}-note` : undefined}
                />
                {password && (
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="absolute top-0.5 right-0.5 text-muted-foreground"
                        aria-label={`${action} ${target}`}
                        aria-controls={id}
                        onClick={() => setVisible(!visible)}
                    >
                        <Icon aria-hidden />
                    </Button>
                )}
            </div>
            {note && (
                <p
                    id={`${id}-note`}
                    className={error ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'}
                >
                    {note}
                </p>
            )}
        </div>
    )
}
