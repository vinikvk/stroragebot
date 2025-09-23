const mineflayer = require('mineflayer')
const { pathfinder, Movements, goals: { GoalBlock } } = require('mineflayer-pathfinder')


const { Vec3 } = require('vec3');


const options = {
  host: 'localhost', // Change this to the ip you want.
  port: 3000, // Change this to the port you want.
  username:"Bot"
}
const storageoptions ={
    cords:{start: new Vec3(78,71,-24),offset: -1 ,axes: 0,},
    size:{corner1:new Vec3(82,68,-24),corner2:new Vec3(74,76,-34)},
    //size:{corner1:new Vec3(82,76,-24),corner2:new Vec3(74,68,-25)},
    //size:{x1:82,y1:68,z:-24,x2:74,y2:76,z2:-25},
    input:{cords:new Vec3(79,71,-22),single:true},
    output:{cords:new Vec3(77,71,-22),single:false}
} 

const bot = mineflayer.createBot(options)
bot.loadPlugin(pathfinder)

module.exports = {bot,storageoptions};
const { storageData,full_storage_scan,findChestsAndCount,getitems,getAllItemsSorted} = require('./storage.js');

bot.once('spawn', () => {
  //const defaultMove = new Movements(bot)
  //bot.pathfinder.setMovements(defaultMove)
  
  bot.waitForChunksToLoad().then(()=>{
        full_storage_scan()
        
  })
  
})

bot.on("whisper",(user,messeage,)=>{
    console.log(messeage)
    const splitmsg = messeage.split(" ")
    switch (splitmsg[0]) {
        case "get":    
            //getitems(splitmsg[1],Math.min(splitmsg[2],576))
            getitems(splitmsg[1],Math.min(splitmsg[2],2304))
            break;
        case "data":
            getitems(splitmsg[1],false).then((items)=>{
                //console.log("Items: "+items.totalCount)
                bot.chat("/msg "+user + " " + splitmsg[1]+ ": "+ items.totalCount)
            })
            break;
        case "dataall":
            const sortedItems =getAllItemsSorted()
            
            if (sortedItems.length === 0) {
                bot.chat("/msg "+user+" [Storage] No items found in storage.");
                break;
            }
            bot.chat("/msg "+user+" [Storage] Items sorted by count:");
            for (const { name, count } of sortedItems) {
                bot.chat(`/msg ${user} - ${name}: ${count}`);
            }
            //console.log(getAllItemsSorted())
            break;
        case "fc":
            full_storage_scan()
            break;
        default:
            break;
    }
    
})



/*

nur matlist support
16 ,unstackble kein support
einlagern
Tasks
crafting




*/