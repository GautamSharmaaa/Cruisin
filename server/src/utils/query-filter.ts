// Governed by .rules v1.0
import type { QueryFilter } from 'mongoose';

/**
 * A filter put together at run time, whose fields Mongoose cannot check against the model.
 * It only informs the type checker; the filter is sent exactly as written.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type BuiltFilter = QueryFilter<any>;
