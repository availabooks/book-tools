function getSystemModule(moduleName="system"){
  console.log("=======> looks like local dev")
        // get files from localhost
  fetch(`${location.origin}/tools/api/${moduleName}.js`).then(response => {
            return response.text(); 
          }).then(code => {
            console.log("got the local file") 
            injectJs(code)
          })		
}


function loadBook(){
   runLocalCode()
}

function getUrl(url){
  console.log("This is the local getUrl---------------------------", url)

  let newUrl=url

  if(url.startsWith("https://system.availabooks.com/2000/02/")){
    console.log("her we go", location.hostname)
    newUrl = url.split("system.availabooks.com/2000/02/").join(location.host + "/tools/system-pages/")
  }

  console.log("new url",newUrl) 
  return newUrl
}

function runLocalCode(){
    console.log("running Local Code")
    // get the local copy of the css so we can see changes without publishing it
    fetch(`${location.origin}/tools/api/css.css`).then(response => {
        return response.text(); 
        }).then(code => {
            //console.log("code", code)
          document.getElementById('dynamic-css').textContent=code
        })	    

    loadCrossOrigin(`book.js`)// load the local copy of the toc object
    // fetch(`../config.json`).then(response => {
    //     return response.json(); 
    //     }).then(bookInfo => {
    //         console.log("bookInfo", bookInfo)
    //       //document.getElementById('dynamic-css').textContent=code
    //       const feedUrl = `https://${bookInfo.blogUrl}/feeds/posts/default/-/book?alt=json-in-script&max-results=1&callback=initialize`
    //       console.log("feedUrl",feedUrl)
    //       loadCrossOrigin(feedUrl)        
    //     })	    
}
