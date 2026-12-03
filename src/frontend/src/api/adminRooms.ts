import type { AdminRoom, CursorPage, Id, LayoutInput, RoomInput, RoomUpdate } from '../types/api'
import { apiRequest, generateIdempotencyKey } from './client'

export interface ListAdminRoomsParams {
  limit?: number
  cursor?: string | null
}

/** Admin rooms list (UC08, operationId: listAdminRooms). */
export function listAdminRoomsApi(
  params: ListAdminRoomsParams = {},
  signal?: AbortSignal,
): Promise<CursorPage<AdminRoom>> {
  return apiRequest<CursorPage<AdminRoom>>('/admin/rooms', {
    query: {
      limit: params.limit,
      cursor: params.cursor ?? undefined,
    },
    signal,
  })
}

/** Admin room detail including active seats (UC08, operationId: getAdminRoom). */
export function getAdminRoomApi(roomId: Id, signal?: AbortSignal): Promise<AdminRoom> {
  return apiRequest<AdminRoom>(`/admin/rooms/${encodeURIComponent(roomId)}`, { signal })
}

/** Create room (UC08, operationId: createRoom). */
export function createRoomApi(input: RoomInput, idempotencyKey?: string): Promise<AdminRoom> {
  return apiRequest<AdminRoom>('/admin/rooms', {
    method: 'POST',
    body: input,
    idempotencyKey: idempotencyKey ?? generateIdempotencyKey('rm_create'),
  })
}

/** Update room metadata (UC08, operationId: updateRoom). */
export function updateRoomApi(roomId: Id, input: RoomUpdate, idempotencyKey?: string): Promise<AdminRoom> {
  return apiRequest<AdminRoom>(`/admin/rooms/${encodeURIComponent(roomId)}`, {
    method: 'PATCH',
    body: input,
    idempotencyKey: idempotencyKey ?? generateIdempotencyKey('rm_update'),
  })
}

/** Replace full 2D seat layout (UC08, operationId: replaceRoomLayout). */
export function replaceRoomLayoutApi(roomId: Id, input: LayoutInput, idempotencyKey?: string): Promise<AdminRoom> {
  return apiRequest<AdminRoom>(`/admin/rooms/${encodeURIComponent(roomId)}/layout`, {
    method: 'PUT',
    body: input,
    idempotencyKey: idempotencyKey ?? generateIdempotencyKey('rm_layout'),
  })
}
