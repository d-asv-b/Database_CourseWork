import type { paths } from './generated'

export type Endpoint = keyof paths
type Verb = Extract<
    keyof paths[Endpoint],
    'get' | 'post' | 'put' | 'patch' | 'delete' | 'head' | 'options' | 'trace'
>

export type Method<P extends Endpoint> = {
    [V in Verb]: paths[P][V] extends { responses: unknown } ? Uppercase<V> : never
}[Verb]

export type Operation<P extends Endpoint, M extends Method<P>> = paths[P][Lowercase<M> & Verb]

export interface RequestOptions {
    body?: unknown
    path?: Record<string, string>
    query?: Record<string, string | number | boolean | undefined>
    signal?: AbortSignal
    refreshOnUnauthorized?: boolean
    idempotencyKey?: string
}

type Json<T> = T extends { content: { 'application/json': infer Body } } ? Body : void
type SuccessStatus<T> = {
    [K in keyof T]: K extends string | number ? (`${K}` extends `2${number}` ? K : never) : never
}[keyof T]

export type Result<Op> = Op extends { responses: infer Responses }
    ? Json<Responses[SuccessStatus<Responses>]>
    : never

type BodyOptions<Op> = Op extends { requestBody: infer Body }
    ? { body: Json<Body> }
    : { body?: never }

type PathOptions<Op> = Op extends {
    parameters: { path: infer Path extends Record<string, string> }
}
    ? { path: Path }
    : { path?: never }

type QueryOptions<Op> = Op extends {
    parameters: { query: infer Query extends NonNullable<RequestOptions['query']> }
}
    ? { query: Query }
    : Op extends {
            parameters: { query?: infer Query extends NonNullable<RequestOptions['query']> }
        }
      ? { query?: Query }
      : { query?: never }

type IdempotencyOptions<Op> = Op extends {
    parameters: { header: { 'Idempotency-Key': infer Key extends string } }
}
    ? { idempotencyKey: Key }
    : { idempotencyKey?: never }

type Options<Op> = Pick<RequestOptions, 'signal' | 'refreshOnUnauthorized'> &
    BodyOptions<Op> &
    PathOptions<Op> &
    QueryOptions<Op> &
    IdempotencyOptions<Op>

// Без тела, обязательного параметра пути или ключа можно опустить объект настроек.
export type RequestArgs<Op> =
    object extends Options<Op> ? [options?: Options<Op>] : [options: Options<Op>]
