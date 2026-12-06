declare const groupType: unique symbol;

/**
 * A group node, by the group whose hooks it holds: what a hook that takes
 * the node — those of `@noverax/courier-react/realtime` — reads the group's
 * endpoints from. Only typed: a node holds nothing under it.
 */
export interface GroupNodeOf<TGroup> {
  readonly [groupType]?: TGroup;
}
