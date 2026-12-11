import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import ItemRow from '../../src/components/ItemRow.vue'

const baseEntry = {
  row: 2,
  title: 'Lamp',
  image: '',
  url: 'https://item.rakuten.co.jp/shop/lamp/',
  price: 3000,
  unit: 1,
  genre: '家電にまつわる物',
  comment: '',
  flag: '',
}

describe('ItemRow ROOM shortcut', () => {
  it('links to the ROOM post when room_url is present', () => {
    const wrapper = mount(ItemRow, {
      props: {
        entry: {
          ...baseEntry,
          room_url: 'https://room.rakuten.co.jp/freddiefujiwara/111',
        },
        editable: false,
      },
    })
    const link = wrapper.find('a.room-btn')
    expect(link.exists()).toBe(true)
    expect(link.attributes('href')).toBe(
      'https://room.rakuten.co.jp/freddiefujiwara/111'
    )
    expect(link.attributes('target')).toBe('_blank')
    expect(link.attributes('rel')).toContain('noopener')
    // the product link stays as the title link
    expect(wrapper.find('a.item-link').attributes('href')).toBe(
      'https://item.rakuten.co.jp/shop/lamp/'
    )
  })

  it('shows no ROOM shortcut without room_url', () => {
    const wrapper = mount(ItemRow, {
      props: { entry: { ...baseEntry }, editable: false },
    })
    expect(wrapper.find('a.room-btn').exists()).toBe(false)
  })
})
