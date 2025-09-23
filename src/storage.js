const fs = require('fs');
const path = require('path');
const { Vec3 } = require('vec3');
const { bot,storageoptions } = require('./index.js');
const { GoalNear } = require('mineflayer-pathfinder').goals
const Movements = require('mineflayer-pathfinder').Movements
//const { pathfinder, Movements, goals: { GoalBlock } } = require('mineflayer-pathfinder')
let storageData = []

module.exports = { storageData,full_storage_scan,findChestsAndCount,getitems,getAllItemsSorted};

const STORAGE_FILE = path.join(__dirname, 'storageData.json');

function save_storage() {
  try {
    fs.writeFileSync(STORAGE_FILE, JSON.stringify(storageData, null, 2), 'utf8');
    console.log("Storage data saved successfully.");
  } catch (err) {
    console.error("Error saving storage data:", err);
  }
}

function load_storage() {
  try {
    if (!fs.existsSync(STORAGE_FILE)) {
      console.log("No storage data file found, starting fresh.");
      return;
    }
    const rawData = fs.readFileSync(STORAGE_FILE, 'utf8');
    storageData = JSON.parse(rawData);
    console.log("Storage data loaded successfully.");
  } catch (err) {
    console.error("Error loading storage data:", err);
  }
}

async function full_storage_scan(){
    bot.chat("/fill 81 68 -21 75 76 -14 air")
    const defaultMove = new Movements(bot)
    bot.pathfinder.setMovements(defaultMove)

    const chests = findChestsInBox(storageoptions.size.corner1,storageoptions.size.corner2)
    //chests.forEach(chest => {console.log(chest)})
    const filterchests = filter_chests(chests) 
    
    const sortetchests = filterchests.slice().sort((a, b) => a.position.z - b.position.z)
    
    await openChestsSequentially(sortetchests)
    
    
}
function filter_chests(chests){
    //return chests.filter(chest => ((chest._properties.type == "left" && chest._properties.facing == "south")|(chest._properties.type == "right" && chest._properties.facing == "north"))&& chest.x < storageoptions.cords.start.x)
    const chests2 = chests.filter(chest => (chest.position.x > storageoptions.cords.start.x))
    const chests1 = chests.filter(chest => (chest.position.x < storageoptions.cords.start.x))
    const chestlower = chests1.filter(chest => (chest._properties.type == "right" && chest._properties.facing == "north")||(chest._properties.type == "left" && chest._properties.facing == "south"))
    const chesthiger = chests2.filter(chest => (chest._properties.type == "left" && chest._properties.facing == "north")||(chest._properties.type == "right" && chest._properties.facing == "south"))
    return [...chestlower, ...chesthiger]
}

function findChestsInBox(corner1, corner2) {
  const chestIds = [
    bot.registry.blocksByName.chest.id,
  ]

  const minX = Math.min(corner1.x, corner2.x)
  const maxX = Math.max(corner1.x, corner2.x)
  const minY = Math.min(corner1.y, corner2.y)
  const maxY = Math.max(corner1.y, corner2.y)
  const minZ = Math.min(corner1.z, corner2.z)
  const maxZ = Math.max(corner1.z, corner2.z)
  const chests = []

  for (let x = minX; x <= maxX; x++) {
    for (let y = minY; y <= maxY; y++) {
      for (let z = minZ; z <= maxZ; z++) {
        const block = bot.blockAt(new Vec3(x, y, z))
        if (block && chestIds.includes(block.type)) {
          chests.push(block)
          
        }
      }
    }
  }

  return chests
}


function goOpenChest(chest) {
  return new Promise((resolve, reject) => {
    const goal = new GoalNear(storageoptions.cords.start.x, storageoptions.cords.start.y, chest.position.z, 0)

    bot.pathfinder.setGoal(goal)

    // Wait until the bot reaches the goal
    bot.once('goal_reached', async () => {
      try {
        const container = await bot.openContainer(chest)
        const chestData = extractChestData(container, chest)
        storageData.push(chestData)
        await bot.waitForTicks(1)
        container.close()
        resolve()
      } catch (err) {
        reject(err)
      }
    })
  })
}
async function openChestsSequentially(sortedChests) {
    await bot.waitForTicks(40)
    storageData = []
  for (const chest of sortedChests) {
    
    try {
      const newz = chest.position.z +10 
      bot.chat("/setblock " + chest.position.x +" "+chest.position.y +" " + newz+" minecraft:redstone_block")
      //await bot.waitForTicks(2)
      await goOpenChest(chest)
       // small pause
    } catch (err) {
      console.log(`Error opening chest at ${chest.position}:`, err)
    }
  }
  //console.log(storageData)
  save_storage()
}

function extractChestData(container, chestBlock) {
  return {
    position: chestBlock.position, // Vec3 { x, y, z }
    items: container.slots
      .map((item, index) => item ? {
        slot: index,
        name: item.name,
        count: item.count
      } : null)
      .filter(item => item !== null)
      .filter(item => item.slot < container.inventoryStart)
  }
}

function chestdata(item ,count){
    const chest_with_item = filterChestsWithItem(storageData,item)
    console.log(chest_with_item)
}
function findChestsAndCount(itemName) {
  let totalCount = 0
  const filtered = storageData.filter(chest => {
    const hasItem = chest.items.some(item => item.name === itemName && item.count > 0)
    if (hasItem) {
      chest.items.forEach(item => {
        if (item.name === itemName) totalCount += item.count
      })
    }
    return hasItem
  })

  return { chests: filtered, totalCount }
}

async function getitems(item ,count){

    const output = findChestsAndCount(item)
    if (count == false){
        return output
    } else {
        const itemnumber = Math.min(count,output.totalCount)
        //console.log(sortChestsByItemCount(storageData,item))
        //console.log("Test")
        await getitemfromchestininv(sortChestsByItemCount(storageData,item),item,itemnumber)
        moveandstoreAllItems()
    }
}

function sortChestsByItemCount(chests, itemName) {
  return chests
    .map(chest => {
      // Count this item inside the chest
      const itemCount = chest.items
        .filter(item => item.name === itemName)
        .reduce((sum, item) => sum + item.count, 0)

      return { ...chest, itemCount }
    })
    .filter(chest => chest.itemCount > 0) // keep only chests that have the item
    .sort((a, b) => a.itemCount - b.itemCount) // sort descending
}
async function getitemfromchestininv(chests,type,count){
    console.log("type: "+ type)
    let itemtype
    try {
        itemtype = bot.registry.itemsByName[type].id;
    }catch(err){
        console.log("[Type error]")
        return;
    }
    let needitems = count
    console.log("NEED: "+ needitems )

    for (const chest of chests) {
        if (needitems == 0) break;

        await getchestaccses(chest) // chest is a Vec3 position
        const container = await bot.openContainer(bot.blockAt(chest.position))
        
        while ( Math.min(container.containerCount(itemtype),needitems) > 0) {
            const maxitems=Math.min(container.containerCount(itemtype),64,needitems)
            await container.withdraw(itemtype, null, maxitems)
            //await bot.waitForTicks(10)
            console.log("NEED: "+ needitems + " Take: " + maxitems +" From: "+chest.position )
            needitems = needitems - maxitems
            
            const chestEntry = storageData.find(
                (c) =>
                    c.position.x === chest.position.x &&
                    c.position.y === chest.position.y &&
                    c.position.z === chest.position.z
            );  
        
            if (chestEntry) {
                const itemEntry = chestEntry.items.find((i) => i.name === type);
                if (itemEntry) {
                    itemEntry.count -= maxitems;
                    if (itemEntry.count <= 0) {
                        // remove item entry completely
                        chestEntry.items = chestEntry.items.filter((i) => i.name !== type);
                    }
                }
            }
        }
        container.close()
    }
    save_storage();
     
    
}
function getchestaccses(chest){
    return new Promise((resolve, reject) => {
        const goal = new GoalNear(storageoptions.cords.start.x, storageoptions.cords.start.y, chest.position.z, 0)
        bot.pathfinder.setGoal(goal)
        // Wait until the bot reaches the goal
        bot.once('goal_reached', async () => {
          try {
            resolve()
          } catch (err) {
            reject(err)
          }
        })
  })
}

async function moveandstoreAllItems() {
    const chest = bot.blockAt(storageoptions.output.cords)
    //console.log(chest)
    const goal = new GoalNear(storageoptions.cords.start.x, storageoptions.cords.start.y, storageoptions.cords.start.z, 0)
    bot.pathfinder.setGoal(goal)
    bot.once("goal_reached",()=>{
        storeAllItems(chest)
    })
    
}

async function storeAllItems(chestBlock) {
  // Open the chest
  const chest = await bot.openChest(chestBlock)

  try {
    // Loop through all items in the bot's inventory
    for (const item of bot.inventory.items()) {
      try {
        // Deposit every item completely
        await chest.deposit(item.type, null, item.count)
        //bot.chat(`Stored ${item.count}x ${item.name}`)
      } catch (err) {
        //bot.chat(`Couldn't store ${item.name}: ${err.message}`)
      }
    }
  } finally {
    // Always close the chest when done
    chest.close()
  }
}
function getAllItemsSorted() {
  const totals = {};

  // 🔹 Collect items from every chest
  for (const chest of storageData) {
    for (const item of chest.items) {
      if (!totals[item.name]) {
        totals[item.name] = 0;
      }
      totals[item.name] += item.count;
    }
  }

  // 🔹 Convert into an array and sort by count
  const sorted = Object.entries(totals)
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);

  return sorted;
}