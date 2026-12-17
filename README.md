# weather-clawd

A Claude Code desktop mod: a little orange mascot sits beside the message box, acts out what Claude is doing, reacts to your typing, and dresses for the real weather, which also falls behind the chat with a moving sun and moon.

![Snow: Santa hat, mug and a snowman beside the message box](docs/snow.png)

| | |
|---|---|
| ![Snowball fight with the snowman](docs/snowball.png) | ![Wandering: dancing on top of the message box](docs/wander.png) |
| ![Rain: jumping in a puddle](docs/rain.png) | ![Thunderstorm: hiding behind the message box](docs/storm.png) |
| ![Sunny: shades and juice under a moving sun](docs/sunny.png) | ![Night: telescope under the moon](docs/night.png) |
| ![Typing a long message: annoyed, "tl;dr"](docs/typing.png) | |

*Rendered from the mod's own drawing code; in the app the weather falls, the sun and moon cross the sky, and he walks around.*

When idle he wanders: along the top of the message box, over to the far side, walking or running, and stops to look around, jump, wave or dance. At home he plays in the weather. When Claude works he acts it out (thinking, typing on a laptop, reading, writing, searching), and while you type he gets more annoyed the longer your message is. `/mascot-demo` shows every scene. He celebrates over your weather: fireworks after a push, confetti when tests pass, sparkles after a commit, balloons when a long job finishes. `/party` (or `/party confetti`, `stars`, `balloons`) shows them on demand.

Weather comes from [Open-Meteo](https://open-meteo.com); your location is guessed via [wttr.in](https://wttr.in) unless you set latitude/longitude in the plugin settings.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install weather-clawd --marketplace aqmo453/weather-clawd
```

Or from a shell:

```
claude plugin install weather-clawd --marketplace aqmo453/weather-clawd
```

In the desktop app: click + next to the prompt box, then Plugins, Add marketplace with `aqmo453/weather-clawd`, then add `weather-clawd`. Set your latitude and longitude in the plugin's settings for accurate weather.
