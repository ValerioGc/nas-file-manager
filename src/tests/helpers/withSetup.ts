import { defineComponent, h, type VNode } from 'vue';
import { mount } from '@vue/test-utils';

/** Mounts a component around `setup`, so lifecycle hooks run as in the app. */
export function withSetup<T>(
  setup: () => T,
  render: (state: T) => VNode = () => h('div'),
  options: { attachTo?: HTMLElement | string } = {},
) {
  let state!: T;
  const wrapper = mount(
    defineComponent({
      setup() {
        state = setup();
        return () => render(state);
      },
    }),
    options,
  );
  return { state, wrapper };
}
