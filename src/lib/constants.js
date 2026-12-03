
const uid=()=>Math.random().toString(36).slice(2,8);
const D={bg:'student',name:'',title:'',email:'',phone:'',loc:'',linkedin:'',github:'',summary:'',skills:[],langs:[],edu:[],exp:[],proj:[],cert:[],act:[],pub:[],ach:'',ref:'',hide:{}};
const BG={student:['Student / fresh graduate','Lead with education, projects, internships and activities. Recruiters expect these from students and new graduates.'],pro:['Working professional','Lead with experience and measurable results. Education moves lower.'],research:['Postgraduate / researcher','Lead with education, thesis and publications. Add teaching or lab work under experience.']};
const ORD={student:['summary','edu','proj','exp','skills','cert','act','ach','langs','pub','ref'],pro:['summary','exp','skills','proj','edu','cert','ach','langs','act','pub','ref'],research:['summary','edu','pub','exp','proj','skills','cert','ach','langs','act','ref']};
const TT={summary:'Summary',edu:'Education',exp:'Work Experience',proj:'Projects',skills:'Skills',cert:'Certifications',act:'Activities & Volunteering',ach:'Achievements',langs:'Languages',pub:'Publications',ref:'References'};
const LV=['SSC','O Level','HSC','A Level','Diploma','Bachelor','Master','MBA / EMBA','PhD'],BD=['SSC','HSC'],OA=['O Level','A Level'],SC=['CGPA /4.00','CGPA /5.00','Percentage','Class / Division'];
const MO=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const fm=v=>v?(v.length>4?MO[+v.slice(5)-1]+' '+v.slice(0,4):v):'';
const res=e=>{if(!e.res)return'';if(BD.includes(e.level))return'GPA '+e.res+'/5.00';if(OA.includes(e.level))return'Grades: '+e.res;const s=e.scale||SC[0];return s.startsWith('CGPA')?'CGPA '+e.res+'/'+s.slice(-4):s==='Percentage'?e.res+'%':e.res};

export { uid, D, BG, ORD, TT, LV, BD, OA, SC, MO, fm, res };
