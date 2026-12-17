import { expect, test } from 'claude-code/testing'

test('the backdrop draws every combination of sky, weather and ground', async ($, on) => {
  on('state.get', () => ({ value: { value: 'idle', version: 1 } }))

  for (const scene of ['wx-d_3', 'wx-ngo_20', 'wx-ngpo_20', 'wx-dgro_30', 'wx-n_25', 'wx-do_10', 'wx-nso_40', 'wx-dro_12', 'wx-nrtro_0', 'wx-drso_50', 'wx-nfo_20', 'wx-nsoy_20', 'wx-dgoc_10', 'wx-nk_20', 'wx-dpb_30', 'snow']) {
    const ui = await $.ui.mount({
      plugin: 'weather-clawd',
      component: 'Backdrop',
      props: { scene, plugin: 'weather-clawd', glass: false },
      surface: 'desktop',
    })
    expect(await ui.find({ type: 'Svg' })).toBeTruthy()
    await ui.unmount()
  }
})
