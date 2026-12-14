// PostgreSQL TIMESTAMP has no offset. Prisma transports its clock fields in a UTC Date.
const beijingOffsetMs = 8 * 60 * 60 * 1000

export function toDatabaseTime(time = new Date()) {
  return new Date(time.getTime() + beijingOffsetMs)
}

export function fromDatabaseTime(time: Date) {
  return new Date(time.getTime() - beijingOffsetMs)
}
