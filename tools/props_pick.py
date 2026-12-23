"""One-off: writes tools/props-lib.json from the hand-picked list below (kept for re-picking)."""
import json
from pathlib import Path

CATEGORIES = [
    ["furniture", "Furniture"], ["food", "Food & Drink"], ["music", "Music"], ["sports", "Sports"],
    ["animals", "Animals"], ["toys", "Toys & Plushies"], ["decor", "Decor & Flowers"],
    ["outdoor", "Outdoors & Beach"], ["gadgets", "Gadgets & School"], ["seasonal", "Seasonal"],
    ["trophies", "Trophies & Statues"],
]
P = """
furniture|chr|1045_00|Shogi Table
furniture|chr|1118_00|Cardboard Box
furniture|chr|1197_00|Wooden Crate
furniture|chr|1239_00|Wastebasket
furniture|chr|1263_00|Ornate Mirror
furniture|chr|1373_00|Easel
furniture|chr|1452_00|Stacked Boxes
furniture|chr|1562_00|Crate Tower
furniture|chr|1638_00|Pillow
furniture|chr|1738_00|Open Box
furniture|chr|4021_00|Kitchen Counter
furniture|chr|4022_00|Kitchen Sink
furniture|rich|1002_00|Treasure Chest
furniture|env|3d/env/mini/mini10005/main/pfb_env_mini10005_main000_000_sofa_a|Green Sofa
furniture|env|3d/env/mini/mini10005/main/pfb_env_mini10005_main000_000_sofa_b|Carrot Sofa
furniture|env|3d/env/mini/mini10005/main/pfb_env_mini10005_main000_000_table_a|Low Table
furniture|env|3d/env/mini/mini10005/main/pfb_env_mini10005_main000_000_white_board|Whiteboard
food|chr|1001_00|Water Bottle
food|chr|1001_05|Cola Bottle
food|chr|1006_00|Cat Mug
food|chr|1023_00|Teacup
food|chr|1028_00|Ramen Tray
food|chr|1032_00|Hamburger
food|chr|1064_00|Coffee Cup
food|chr|1085_00|Banana
food|chr|1117_00|Soft Serve
food|chr|1128_00|Tropical Drink
food|chr|1135_00|Donut
food|chr|1145_00|Drumstick
food|chr|1166_00|Yakisoba
food|chr|1190_00|Lava Cake
food|chr|1207_00|Carrot
food|chr|1229_00|Parfait
food|chr|1238_00|Carrot Soda
food|chr|1302_00|Strawberry Parfait
food|chr|1308_00|Apple
food|chr|1346_00|Tower Burger
food|chr|1354_00|Triple Scoop
food|chr|1364_00|Watermelon
food|chr|1365_00|Watermelon Slice
food|chr|1371_00|Shaved Ice
food|chr|1381_00|Candy Apple
food|chr|1403_00|Popcorn
food|chr|1486_00|Curry Rice
food|chr|1496_00|Hamburg Steak
food|chr|1506_00|Pizza Slice
food|chr|1512_00|Strawberry
food|chr|1517_00|Vegetable Basket
food|chr|1527_00|Onigiri
food|chr|1672_00|Milk Carton
food|chr|1705_00|Mont Blanc
food|chr|1763_00|Ramen Mountain
food|chr|1787_00|Pizza
food|chr|1793_00|Layer Cake
food|chr|7007_00|Fruit Cake
food|chr|7011_00|Ramen Bowl
food|toon|1030_00|Omurice
food|toon|1035_00|Okonomiyaki
food|toon|1038_00|Pudding
music|chr|1024_00|Microphone
music|chr|1269_00|Violin
music|chr|1396_00|Keyboard
music|chr|1422_00|Accordion
music|chr|1480_00|DJ Booth
music|chr|1561_00|Electric Guitar
music|chr|1563_00|Bass Guitar
music|chr|1564_00|Snare Drum
music|chr|1577_00|Floor Tom
music|chr|1578_00|Bass Drum
music|chr|1579_00|Tom Drum
music|chr|1581_00|Cymbal Stand
music|chr|1583_00|Hi-Hat
music|chr|1661_00|Trumpet
music|chr|1753_00|Harmonica
music|chr|1778_00|Mic Stand
music|toon|1021_00|Grand Piano
music|toon|1114_00|Tambourine
music|chr|1139_00|Love Fan
sports|chr|1009_00|Dumbbell
sports|chr|1041_00|Volleyball
sports|chr|1050_00|Punching Bag
sports|chr|1086_00|Barbell
sports|chr|1273_00|Snowboard
sports|chr|1338_00|Basketball
sports|chr|1378_00|Soccer Ball
sports|chr|1383_01|Baseball Bat
sports|chr|1447_00|High Jump Bar
sports|chr|1450_00|Archery Target
sports|chr|1465_00|Basketball Hoop
sports|chr|1469_00|Pitching Target
sports|chr|1470_00|Baseball Glove
sports|chr|1575_00|Weight Bench
sports|chr|1590_00|Kettlebell
sports|chr|1706_00|Tennis Racket
sports|chr|1718_00|Ping Pong Paddle
sports|chr|1210_00|Pom-pom
animals|chr|1014_00|Eagle
animals|chr|1092_00|Dolphin
animals|chr|1107_00|Tuna
animals|chr|1199_00|Bluebird
animals|chr|1225_00|Doberman
animals|chr|1253_00|Raccoon Dog
animals|chr|1415_00|Snow Monkey
animals|chr|1434_00|Seagull
animals|chr|1448_00|Black Cat
animals|chr|1655_00|Red Bird
animals|rich|1001_00|Ostrich
animals|toon|1053_00|Camel
animals|toon|1094_00|Ice Wolf
animals|toon|1167_00|Squirrel
toys|chr|1205_00|Shiba Plush
toys|chr|1208_00|Doll
toys|chr|1259_00|Uma Plush
toys|chr|1405_00|Paper Plane
toys|chr|1414_00|Sheep Plush
toys|chr|1500_00|Bunny Plush
toys|chr|1501_00|Tanuki Plush
toys|chr|1532_00|Cat Plush
toys|chr|1548_00|Dalmatian Plush
toys|chr|1657_00|Dragon Plush
toys|chr|1658_00|Turtle Plush
toys|chr|1720_00|Star Ball
toys|chr|1746_00|Giant Die
toys|chr|1752_00|Spinning Top
toys|chr|1812_00|Chess Pawn
toys|chr|1813_00|Chess Knight
toys|chr|1814_00|Chess King
toys|chr|1844_00|Frog Plush
toys|toon|1089_00|Teddy Bear
toys|toon|1115_00|Patchwork Pup
toys|toon|1149_00|Big Monster Plush
toys|chr|1247_00|Water Pistol
decor|chr|1004_00|Gift Box
decor|chr|1019_00|Crystal Ball
decor|chr|1022_00|Rose
decor|chr|1035_00|Blue Bouquet
decor|chr|1113_00|Daruma
decor|chr|1114_00|Ema Plaque
decor|chr|1121_00|Flower Bouquet
decor|chr|1131_00|Pink Bouquet
decor|chr|1272_00|Golden Fan
decor|chr|1303_00|Ruby
decor|chr|1306_00|Lantern
decor|chr|1641_00|Paper Crane
decor|chr|1664_00|Heart Cushion
decor|chr|1665_00|Team Banner
decor|chr|1677_00|Candle
decor|chr|1690_00|Spring Bouquet
decor|chr|1834_00|Red Roses
decor|toon|1013_00|Balloon
decor|toon|1077_00|Garden Gnome
outdoor|chr|1047_00|Raft
outdoor|chr|1054_00|Beach Bucket
outdoor|chr|1176_00|Pink Umbrella
outdoor|chr|1201_00|Lace Parasol
outdoor|chr|1243_00|Giant Shell
outdoor|chr|1332_00|Paddle Board
outdoor|chr|1441_00|Big Rock
outdoor|chr|1492_00|Lily Pad
outdoor|chr|1572_00|Log
outdoor|chr|1592_00|Wagasa Parasol
outdoor|chr|1696_00|Beach Ball
outdoor|chr|1801_00|Camping Lantern
outdoor|chr|1802_00|Picnic Basket
outdoor|chr|1817_00|Beach Parasol
outdoor|chr|4004_00|Watering Can
outdoor|chr|4014_00|Wheelbarrow
outdoor|toon|1104_00|Hammock
outdoor|toon|1106_00|Swim Ring
gadgets|chr|1002_00|Smartphone
gadgets|chr|1003_00|Open Book
gadgets|chr|1038_00|Megaphone
gadgets|chr|1076_00|School Bag
gadgets|chr|1084_00|Quiz Buzzer
gadgets|chr|1088_01|Laptop
gadgets|chr|1129_00|Backpack
gadgets|chr|1185_00|Robot
gadgets|chr|1320_00|Game Controller
gadgets|chr|1385_00|Binoculars
gadgets|chr|1416_00|Camera
gadgets|chr|1443_00|Drone
gadgets|chr|1446_00|Video Camera
gadgets|chr|1466_00|Retro Camera
gadgets|chr|1522_00|Trunk
gadgets|chr|1573_00|Sports Car
seasonal|chr|1132_00|Mummy Plush
seasonal|chr|1133_00|Bat
seasonal|chr|1134_00|Pumpkin Bat
seasonal|chr|1154_00|Gingerbread Man
seasonal|chr|1155_00|Gingerbread Uma
seasonal|chr|1187_00|Heart Chocolate
seasonal|chr|1255_00|Pumpkin Ghost
seasonal|chr|1256_00|Snow Bunny
seasonal|chr|1281_00|Mochi Mortar
seasonal|chr|1282_00|Mochi Mallet
seasonal|chr|1283_00|Kagami Mochi
seasonal|chr|4011_00|Sleigh
seasonal|chr|4035_00|Mikoshi
seasonal|toon|1125_00|Lucky Carrot
trophies|chr|1115_00|Golden Horseshoe
trophies|chr|1321_00|Victory Wreath
trophies|chr|1369_00|Triumphal Arch
trophies|chr|1637_00|Uma Statue
trophies|chr|1642_00|Goddess Statue
trophies|chr|1662_00|Horseshoe Trophy
trophies|toon|1134_00|Shadow Knight
trophies|env|3d/env/mini/mini10001/prop/pfb_env_mini10001_prop000_000|Silver Cup
trophies|env|3d/env/mini/mini10001/prop/pfb_env_mini10001_prop001_000|Trophy Plaque
"""


def prefab(kind, key):
    if kind == "chr":
        return f"3d/chara/prop/prop{key}/pfb_chr_prop{key}"
    if kind == "toon":
        return f"3d/chara/toonprop/toon_prop{key}/pfb_toon_prop{key}"
    if kind == "rich":
        return f"3d/chara/richprop/rich_prop{key}/pfb_rich_prop{key}"
    return key


props, seen = [], set()
for line in P.strip().splitlines():
    cat, kind, key, name = line.split("|")
    pid = name.lower().replace("'", "").replace("&", "and").replace(" ", "-")
    assert pid not in seen, pid
    seen.add(pid)
    props.append({"id": pid, "name": name, "category": cat, "prefab": prefab(kind, key),
                  "kind": "env" if kind == "env" else "chara"})
Path(__file__).with_name("props-lib.json").write_text(
    json.dumps({"categories": [{"id": c, "name": n} for c, n in CATEGORIES], "props": props}, indent=1), encoding="utf-8")
print(len(props), "props")
